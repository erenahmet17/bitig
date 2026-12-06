// Otomatik yerel yedek: kullanıcının seçtiği bir klasöre (File System Access API) düzenli
// olarak bitig-yedek-YYYY-MM-DD-HHmm.json yazar, en yeni N dosyayı tutar.
//
// - Ayarlar ve klasör tutamacı ayrı küçük bir veritabanında ('bitig-settings') durur;
//   ana 'bitig' veritabanına ve dışa aktarımlara asla girmez.
// - Uygulama kapalıyken zamanlayıcı yoktur: açılışta ve değişikliklerden sonra kontrol edilir.
// - Tarayıcı yeniden başlayınca yazma izni genellikle "prompt"a döner; izin sessizce
//   istenemez, kullanıcı tıklayınca requestPermission çağrılır.
import Dexie from 'dexie';
import { useSyncExternalStore } from 'react';
import { db, exportAll } from './db.js';

export const FILE_PREFIX = 'bitig-yedek';
const FILE_RE = /^bitig-yedek-\d{4}-\d{2}-\d{2}-\d{4}\.json$/;
export const KEEP = 10;

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const QUIET_MS = 2 * MIN; // son değişiklikten bu kadar sonra yedeklenir
const CHECK_MS = MIN; // bu aralıkla kontrol edilir
const STARTUP_DELAY = 6000; // açılışı yavaşlatmasın
const ERROR_BACKOFF = 15 * MIN; // hata sonrası otomatik denemeler arası bekleme
// Değişiklik varken, en yeni yedek bu kadar eskiyse yeni yedek alınır
const INTERVAL = { open: 10 * MIN, daily: DAY, weekly: 7 * DAY };
// Açılıştaki ilk kontrolde ("her açılışta" sık yeniden yüklemede dosya yağdırmasın)
const STARTUP_INTERVAL = { open: 2 * MIN, daily: DAY, weekly: 7 * DAY };
export const FREQUENCIES = ['open', 'daily', 'weekly'];

export const REMINDER_AFTER = 7 * DAY;
const REMINDER_SNOOZE = 3 * DAY;

export const supported = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

const sdb = new Dexie('bitig-settings');
sdb.version(1).stores({ kv: '' }); // anahtar → değer
const HANDLE_KEY = 'autobackup.dir';

const DEFAULTS = {
  enabled: false,
  frequency: 'daily',
  includePdfs: true,
  keep: KEEP,
  folderName: null,
  lastBackupAt: null,
  lastError: null, // { code: 'notFound' | 'permission' | 'other', message, at }
  lastChangeAt: null,
  lastManualBackupAt: null,
  firstSeenAt: null,
  reminderSnoozedUntil: null,
};
const KEYS = Object.keys(DEFAULTS);
const dbKey = (k) => 'autobackup.' + k;

let settings = { ...DEFAULTS };
let handle = null;
let loaded = false;
let running = false;
let permission = null; // 'granted' | 'prompt' | 'denied' | null
let blocked = null; // null | 'permission': yedek gerekiyor ama izin yok
let memChangeAt = 0;

// ---------------- Abonelik ----------------
const listeners = new Set();
let snapshot = makeSnapshot();

function makeSnapshot() {
  return { ...settings, supported, loaded, running, permission, blocked, hasFolder: !!handle };
}
function emit() {
  snapshot = makeSnapshot();
  listeners.forEach((fn) => fn());
}
export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function getState() {
  return snapshot;
}
export function useAutoBackup() {
  return useSyncExternalStore(subscribe, getState, getState);
}

// ---------------- Ayarlar ----------------
async function reloadSettings() {
  const vals = await sdb.kv.bulkGet(KEYS.map(dbKey));
  KEYS.forEach((k, i) => (settings[k] = vals[i] === undefined ? DEFAULTS[k] : vals[i]));
  emit();
}

async function patch(obj) {
  Object.assign(settings, obj);
  emit();
  const keys = Object.keys(obj);
  await sdb.kv.bulkPut(
    keys.map((k) => obj[k]),
    keys.map(dbKey)
  );
}

export const setFrequency = (frequency) => FREQUENCIES.includes(frequency) && patch({ frequency });
export const setIncludePdfs = (includePdfs) => patch({ includePdfs: !!includePdfs });
export const markManualBackup = () => patch({ lastManualBackupAt: Date.now() });
export const snoozeReminder = () => patch({ reminderSnoozedUntil: Date.now() + REMINDER_SNOOZE });

// ---------------- İzin ve klasör ----------------
async function queryPerm(h) {
  try {
    return await h.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'prompt';
  }
}

function setPermission(p) {
  permission = p;
  if (p === 'granted' && blocked === 'permission') blocked = null;
  emit();
}

// Kullanıcı tıklamasıyla çağrılmalı (requestPermission kullanıcı etkileşimi ister)
export async function grantPermission() {
  if (!handle) return false;
  let p = await queryPerm(handle);
  if (p !== 'granted') {
    try {
      p = await handle.requestPermission({ mode: 'readwrite' });
    } catch {
      p = 'denied';
    }
  }
  setPermission(p);
  if (p === 'granted') check({ ignoreQuiet: true });
  return p === 'granted';
}

// Kullanıcı tıklamasıyla çağrılmalı. Vazgeçilirse null döner.
export async function chooseFolder() {
  if (!supported) return null;
  let h;
  try {
    h = await window.showDirectoryPicker({ mode: 'readwrite', id: 'bitig-backup', startIn: 'documents' });
  } catch (e) {
    if (e?.name === 'AbortError') return null;
    throw e;
  }
  handle = h;
  await sdb.kv.put(h, HANDLE_KEY);
  await patch({ folderName: h.name, lastError: null });
  setPermission(await queryPerm(h));
  return h;
}

// Kullanıcı tıklamasıyla çağrılmalı. Açarken klasör yoksa seçtirir ve hemen ilk yedeği alır.
export async function setEnabled(on) {
  if (!on) {
    blocked = null;
    await patch({ enabled: false });
    return true;
  }
  if (!handle) {
    if (!(await chooseFolder())) return false;
  } else if (!(await grantPermission())) {
    return false;
  }
  await patch({ enabled: true });
  runBackup({ reason: 'enable' });
  return true;
}

// ---------------- Yedekleme ----------------
const pad = (n) => String(n).padStart(2, '0');
function fileName(d) {
  return `${FILE_PREFIX}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
}

async function rotate(dir, keep) {
  const names = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'file' && FILE_RE.test(name)) names.push(name);
  }
  names.sort().reverse(); // ad tarih sırasına göre olduğundan en yeni başta
  for (const name of names.slice(Math.max(1, keep))) {
    try {
      await dir.removeEntry(name);
    } catch {}
  }
}

async function writeBackup() {
  const data = await exportAll({ includePdfs: settings.includePdfs });
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = fileName(new Date());
  const fh = await handle.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(blob);
    await w.close(); // yazılan veri ancak close ile dosyaya geçer; yarıda kalırsa eski dosyalar bozulmaz
  } catch (e) {
    try {
      await w.abort();
    } catch {}
    throw e;
  }
  await rotate(handle, settings.keep || KEEP);
  return name;
}

function classify(e) {
  const name = e?.name;
  if (name === 'NotFoundError') return 'notFound';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission';
  return 'other';
}

let current = null;

// reason: 'manual' | 'enable' (kullanıcı tıklaması, gerekirse izin ister) | 'startup' | 'auto'
// Sonuç: { ok, name?, skipped?, code?, message? }. Aynı anda iki yedek çalışmaz
// (aynı sekmede promise, sekmeler arasında Web Locks ile).
export function runBackup({ reason = 'manual', expectLast } = {}) {
  if (current) return current;
  current = doRun(reason, expectLast).finally(() => {
    current = null;
    running = false;
    emit();
  });
  return current;
}

async function doRun(reason, expectLast) {
  const interactive = reason === 'manual' || reason === 'enable';
  if (!handle) return { ok: false, code: 'noFolder' };

  let p = await queryPerm(handle);
  if (p !== 'granted' && interactive) {
    try {
      p = await handle.requestPermission({ mode: 'readwrite' });
    } catch {
      p = 'denied';
    }
  }
  setPermission(p);
  if (p !== 'granted') {
    if (!interactive) blocked = 'permission';
    emit();
    return { ok: false, code: 'permission' };
  }

  const job = async () => {
    if (!interactive) {
      // Başka bir sekme az önce yedeklemiş olabilir
      await reloadSettings();
      if (expectLast !== undefined && settings.lastBackupAt !== expectLast) return { ok: true, skipped: true };
    }
    running = true;
    emit();
    const name = await writeBackup();
    await patch({ lastBackupAt: Date.now(), lastError: null });
    return { ok: true, name };
  };

  try {
    if (navigator.locks?.request) {
      return await navigator.locks.request('bitig-autobackup', interactive ? {} : { ifAvailable: true }, (lock) =>
        lock ? job() : { ok: true, skipped: true }
      );
    }
    return await job();
  } catch (e) {
    const code = classify(e);
    if (code === 'permission') setPermission(await queryPerm(handle));
    await patch({ lastError: { code, message: e?.message || String(e), at: Date.now() } });
    return { ok: false, code, message: e?.message };
  }
}

function isDue(now, startup) {
  const changeAt = Math.max(settings.lastChangeAt || 0, memChangeAt || 0);
  const last = settings.lastBackupAt || 0;
  if (last && changeAt <= last) return false; // yedeklenmemiş değişiklik yok
  const gap = (startup ? STARTUP_INTERVAL : INTERVAL)[settings.frequency] ?? DAY;
  return !last || now - last >= gap;
}

async function check({ startup = false, ignoreQuiet = false } = {}) {
  if (!loaded || !settings.enabled || !handle || current) return;
  try {
    await reloadSettings();
    if (!settings.enabled) return;
    const err = settings.lastError;
    if (err?.code === 'notFound') return; // kullanıcının klasörü yeniden seçmesi gerekiyor
    const now = Date.now();
    if (err?.code === 'other' && now - (err.at || 0) < ERROR_BACKOFF) return;
    const changeAt = Math.max(settings.lastChangeAt || 0, memChangeAt || 0);
    if (!ignoreQuiet && changeAt && now - changeAt < QUIET_MS) return;
    if (!isDue(now, startup)) {
      if (blocked) {
        blocked = null;
        emit();
      }
      return;
    }
    const p = await queryPerm(handle);
    if (p !== 'granted') {
      permission = p;
      blocked = 'permission'; // arayüz "Yedekleme için izin ver" gösterir
      emit();
      return;
    }
    await runBackup({ reason: startup ? 'startup' : 'auto', expectLast: settings.lastBackupAt });
  } catch (e) {
    console.warn('Otomatik yedek kontrolü başarısız:', e);
  }
}

// ---------------- Değişiklik takibi ----------------
const MAIN_PREFIX = `idb://${db.name}/`;
const SETTINGS_PREFIX = `idb://${sdb.name}/`;
let persistTimer = null;
let reloadTimer = null;

// Dexie her yazma işleminden sonra (diğer sekmelerdekiler dahil) 'storagemutated' yayar
function onMutated(parts) {
  const keys = Object.keys(parts || {});
  if (keys.some((k) => k.startsWith(MAIN_PREFIX))) {
    memChangeAt = Date.now();
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => patch({ lastChangeAt: memChangeAt }).catch(() => {}), 3000);
  }
  if (keys.some((k) => k.startsWith(SETTINGS_PREFIX))) {
    // Başka sekmede değişen ayarlar/yedek zamanı arayüze yansısın
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => reloadSettings().catch(() => {}), 400);
  }
}

let inited = false;
export function initAutoBackup() {
  if (inited) return;
  inited = true;
  Dexie.on('storagemutated', onMutated);
  (async () => {
    await reloadSettings();
    if (supported) {
      try {
        handle = (await sdb.kv.get(HANDLE_KEY)) || null;
      } catch {
        handle = null;
      }
    }
    if (!settings.firstSeenAt) await patch({ firstSeenAt: Date.now() });
    if (handle) permission = await queryPerm(handle);
    loaded = true;
    emit();
    if (supported) {
      setTimeout(() => check({ startup: true }), STARTUP_DELAY);
      setInterval(() => check(), CHECK_MS);
    }
  })().catch((e) => console.warn('Otomatik yedek başlatılamadı:', e));
}

// ---------------- Yardımcılar (arayüz) ----------------
// Hatırlatma: otomatik yedek kapalıyken son yedek 7 günden eskiyse
export function reminderInfo(s, hasData, now = Date.now()) {
  if (!s.loaded || !hasData) return null;
  if (s.supported && s.enabled && s.hasFolder) return null;
  if (s.reminderSnoozedUntil && now < s.reminderSnoozedUntil) return null;
  const last = Math.max(s.lastManualBackupAt || 0, s.lastBackupAt || 0);
  const ref = last || s.firstSeenAt || now;
  if (now - ref < REMINDER_AFTER) return null;
  return { last: last || null };
}

export function timeAgo(ts, lang, now = Date.now()) {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const diff = Math.round((ts - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return rtf.format(0, 'second');
  if (abs < 45 * 60) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 22 * 3600) return rtf.format(Math.round(diff / 3600), 'hour');
  return rtf.format(Math.round(diff / 86400), 'day');
}
