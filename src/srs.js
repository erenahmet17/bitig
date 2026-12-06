// Aralıklı tekrar (SM-2'nin sadeleştirilmiş bir çeşidi). Saf fonksiyonlar: veritabanına dokunmaz.
// Her soru-cevap satırında şu alanlar tutulur:
//   ease (kolaylık katsayısı, varsayılan 2.5), interval (gün, kesirli olabilir),
//   reps (art arda doğru sayısı), lapses (unutma sayısı), due (bir sonraki tekrar zamanı, ms),
//   lastReviewedAt (son tekrar zamanı, ms).
// Hiç çalışılmamış sorunun `due` alanı yoktur: "yeni" sayılır, "vadesi gelmiş" sayılmaz.

export const GRADES = ['again', 'good', 'easy']; // bilemedim, bildim, kolay
export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const RELEARN_MS = 10 * MINUTE; // "Bilemedim" sonrası aynı oturumda tekrar
// Vadesine bu kadar kalmış kartlar da "vadesi gelmiş" sayılır (10 dk'lık tekrarlar oturumda kaybolmasın)
const LEARN_AHEAD_MS = 20 * MINUTE;

// Yerel saatle günün başı / sonu (yaz saati geçişlerinde de doğru çalışsın diye Date ile)
export function startOfDay(ts) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
export function endOfDay(ts) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1;
}
// Bugünden n takvim günü sonrasının başı (gece 00:00)
export function addDays(ts, n) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}
// İki zaman arasındaki takvim günü farkı (b - a)
export function dayDiff(a, b) {
  return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
}
export const dayKey = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

// Bir değerlendirmeden sonra kartın yeni alanlarını döndürür.
// rand: bulanıklık için (testte ya da ipucu gösterirken sabit 0.5 verilirse bulanıklık olmaz)
export function schedule(card, grade, now = Date.now(), rand = Math.random) {
  const ease = card.ease ?? DEFAULT_EASE;
  const reps = card.reps ?? 0;
  const lapses = card.lapses ?? 0;
  const prev = card.interval ?? 0;

  if (grade === 'again') {
    return {
      ease: Math.max(MIN_EASE, round2(ease - 0.2)),
      interval: 0,
      reps: 0,
      lapses: lapses + 1,
      due: now + RELEARN_MS,
      lastReviewedAt: now,
    };
  }

  // "Bildim": 1 gün → 3 gün → önceki aralık × kolaylık.
  // Vadesinden önce tekrar edildiyse (ör. "Tümü" ile sınav öncesi) aralık geçen süre kadar büyür,
  // ama doğru cevapta hiçbir zaman kısalmaz.
  // (vadeler gece yarısına hizalı olduğu için geçen süre takvim günüyle ölçülür)
  const elapsed = card.lastReviewedAt ? dayDiff(card.lastReviewedAt, now) : prev;
  const base = Math.max(1, Math.min(prev, elapsed));
  let interval = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(prev, base * ease);
  let nextEase = ease;
  if (grade === 'easy') {
    // "Kolay": ilk seferde 4 gün, sonra "bildim"in 1.3 katı; kolaylık artar
    interval = reps === 0 ? 4 : interval * 1.3;
    nextEase = round2(ease + 0.15);
  }
  // ±%5 bulanıklık: aynı gün eklenen kartlar hep aynı güne yığılmasın
  if (interval >= 2) interval *= 1 + (rand() * 2 - 1) * 0.05;
  interval = round2(interval);

  // Vade, hedef günün başına (00:00) hizalanır: o gün boyunca "bugün vadesi gelmiş" sayılır
  return {
    ease: nextEase,
    interval,
    reps: reps + 1,
    lapses,
    due: addDays(now, Math.max(1, Math.round(interval))),
    lastReviewedAt: now,
  };
}

// Üç düğme için bir sonraki tekrara kalan süre (ms), bulanıklıksız.
// Günlük aralıklarda saat farkı değil takvim günü gösterilir (gece 23'te "1 gün", "1 saat" değil).
export function previewAll(card, now = Date.now()) {
  const out = {};
  for (const g of GRADES) {
    const next = schedule(card, g, now, () => 0.5);
    out[g] = next.interval > 0 ? dayDiff(now, next.due) * DAY : next.due - now;
  }
  return out;
}

export const isNew = (qa) => qa.due == null;
export const isDue = (qa, now = Date.now()) => qa.due != null && qa.due <= now + LEARN_AHEAD_MS;
export const isDueToday = (qa, now = Date.now()) => qa.due != null && qa.due <= endOfDay(now);
export const dueCount = (list, now = Date.now()) => list.reduce((n, q) => n + (isDue(q, now) ? 1 : 0), 0);
export const newCount = (list) => list.reduce((n, q) => n + (isNew(q) ? 1 : 0), 0);

// Süreyi kısa bir birime çevirir: { unit: 'min'|'hour'|'day'|'week'|'month'|'year', n }
export function humanSpan(ms) {
  if (ms < 60 * MINUTE) return { unit: 'min', n: Math.max(1, Math.round(ms / MINUTE)) };
  if (ms < DAY - 30 * MINUTE) return { unit: 'hour', n: Math.round(ms / (60 * MINUTE)) };
  const d = Math.max(1, Math.round(ms / DAY));
  if (d < 14) return { unit: 'day', n: d };
  if (d < 60) return { unit: 'week', n: Math.round(d / 7) };
  if (d < 365) return { unit: 'month', n: Math.round(d / 30) };
  return { unit: 'year', n: Math.round((d / 365) * 10) / 10 };
}

function round2(x) {
  return Math.round(x * 100) / 100;
}
