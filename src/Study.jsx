import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  X,
  GraduationCap,
  Shuffle,
  Clock,
  ListOrdered,
  RotateCcw,
  CircleCheck,
  Eye,
  Trophy,
  Repeat,
  FileText,
  CalendarClock,
  Sparkles,
  Zap,
} from 'lucide-react';
import { db, reviewQA } from './db.js';
import Markdown from './Markdown.jsx';
import { useObjectURL } from './utils.js';
import { useT } from './i18n.js';
import { isDue, isNew, previewAll, humanSpan, endOfDay, addDays } from './srs.js';
import './i18n/srs.js';
import './srs.css';

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Akıllı sıra: önce vadesi gelenler (vadesi en çok geçmiş önce), sonra yeni sorular,
// en sonda vadesi henüz gelmemişler. Yeni sorularda eski "Tekrar bak" işaretliler önce gelir.
const STATUS_RANK = { review: 0, known: 2 };
function sortSmart(list, now) {
  const due = [];
  const fresh = [];
  const later = [];
  for (const q of list) (isNew(q) ? fresh : isDue(q, now) ? due : later).push(q);
  due.sort((a, b) => a.due - b.due);
  fresh.sort((a, b) => (STATUS_RANK[a.status] ?? 1) - (STATUS_RANK[b.status] ?? 1)); // kararlı: menü sırası korunur
  later.sort((a, b) => a.due - b.due);
  return [...due, ...fresh, ...later];
}

// Başlangıç bölümü ve altındakiler, menüdeki sırayla; her biri için başlangıca göre yol.
// rootId = ROOT ('') verilirse tüm dersler dahil olur (ana sayfadaki "Tekrara başla").
function sectionsInOrder(rootId, tree) {
  const out = [];
  const walk = (id, trail) => {
    out.push({ id, trail });
    for (const c of tree.children.get(id) || []) walk(c.id, [...trail, c.name]);
  };
  walk(rootId, []);
  return out;
}

const FILTERS = [
  { id: 'due', labelKey: 'srs.filter.due', icon: CalendarClock, test: (q, now) => isDue(q, now) },
  { id: 'new', labelKey: 'srs.filter.new', icon: Sparkles, test: (q) => isNew(q) },
  { id: 'all', labelKey: 'qa.status.all', test: () => true },
  { id: 'review', labelKey: 'qa.status.review', icon: RotateCcw, test: (q) => q.status === 'review' },
  { id: 'none', labelKey: 'qa.status.none', test: (q) => !q.status },
  { id: 'known', labelKey: 'qa.status.known', icon: CircleCheck, test: (q) => q.status === 'known' },
];

const ORDERS = [
  { id: 'smart', icon: Clock, labelKey: 'srs.order.smart', hintKey: 'srs.order.smartHint' },
  { id: 'shuffle', icon: Shuffle, labelKey: 'study.order.shuffle', hintKey: 'study.order.shuffleHint' },
  { id: 'sequential', icon: ListOrdered, labelKey: 'study.order.sequential', hintKey: 'study.order.sequentialHint' },
];

const GRADE_BUTTONS = [
  { grade: 'again', key: '1', cls: 'judge-no', icon: RotateCcw, labelKey: 'srs.again' },
  { grade: 'good', key: '2', cls: 'judge-yes', icon: CircleCheck, labelKey: 'srs.good' },
  { grade: 'easy', key: '3', cls: 'judge-easy', icon: Zap, labelKey: 'srs.easy' },
];

function readInitialOrder() {
  try {
    const saved = localStorage.getItem('study-order');
    if (saved && ORDERS.some((o) => o.id === saved)) return saved;
    const legacy = localStorage.getItem('study-mixed');
    if (legacy === '0') return 'sequential';
    if (legacy === '1') return 'shuffle';
  } catch {}
  return 'smart';
}

function readSavedFilter() {
  try {
    return localStorage.getItem('study-filter') || 'all';
  } catch {
    return 'all';
  }
}

// Süreyi "10 dk", "3 gün", "2 hf" gibi kısa metne çevirir
function useSpanLabel() {
  const { t, lang } = useT();
  return (ms) => {
    const { unit, n } = humanSpan(ms);
    return t('srs.unit.' + unit, { n: n.toLocaleString(lang) });
  };
}

// section: bir ders/bölüm ya da { id: ROOT, name } (tüm dersler)
// initialFilter: açılışta seçili filtre ('due', 'new', ...). Verilmezse vadesi gelen varsa 'due'.
export default function StudyMode({ section, tree, onClose, initialFilter }) {
  const { t } = useT();
  const order = useMemo(() => sectionsInOrder(section.id, tree), [section.id, tree]);
  const all = useLiveQuery(async () => {
    const ids = order.map((s) => s.id);
    const rows = await db.qas.where('sectionId').anyOf(ids).toArray();
    const pos = new Map(order.map((s, i) => [s.id, i]));
    const trail = new Map(order.map((s) => [s.id, s.trail]));
    rows.sort((a, b) => pos.get(a.sectionId) - pos.get(b.sectionId) || a.order - b.order);
    return rows.map((q) => ({ ...q, trail: trail.get(q.sectionId) }));
  }, [order]);

  // null: kullanıcı henüz seçmedi (varsayılan aşağıda hesaplanır)
  const [filter, setFilter] = useState(initialFilter || null);
  const [savedFilter] = useState(readSavedFilter);
  const [orderMode, setOrderMode] = useState(readInitialOrder);
  // null: ayar ekranı; dizi: o anki tur ("Bilemedim" denen kart sona yeniden eklenir)
  const [deck, setDeck] = useState(null);
  const [idx, setIdx] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [results, setResults] = useState([]); // her kartın turdaki ilk cevabı: { id, qa, grade }

  useEffect(() => {
    try {
      if (filter) localStorage.setItem('study-filter', filter);
      localStorage.setItem('study-order', orderMode);
    } catch {}
  }, [filter, orderMode]);

  // Kartların en güncel hâli (tekrar planı değiştikçe canlı güncellenir)
  const live = useMemo(() => new Map((all || []).map((q) => [q.id, q])), [all]);

  const counts = useMemo(() => {
    const now = Date.now();
    const m = {};
    for (const f of FILTERS) m[f.id] = (all || []).filter((q) => f.test(q, now)).length;
    return m;
  }, [all]);

  // Açılışta vadesi gelen varsa onu seç; kayıtlı filtrede soru yoksa "Tümü"ne düş
  const wanted = filter ?? (counts.due ? 'due' : savedFilter);
  const validFilter = FILTERS.some((f) => f.id === wanted) ? wanted : 'all';
  const activeFilter = all && !counts[validFilter] && counts.all > 0 ? 'all' : validFilter;

  const start = (list) => {
    const now = Date.now();
    const ordered = orderMode === 'shuffle' ? shuffle(list) : orderMode === 'smart' ? sortSmart(list, now) : [...list];
    setDeck(ordered);
    setIdx(0);
    setRevealed(false);
    setResults([]);
  };

  const done = deck && idx >= deck.length;
  const current = deck && !done ? live.get(deck[idx].id) || deck[idx] : null;

  const answer = useCallback(
    async (grade) => {
      if (!current) return;
      setResults((r) => (r.some((x) => x.id === current.id) ? r : [...r, { id: current.id, qa: current, grade }]));
      // Bilemediğin kart aynı oturumda tekrar sorulur
      if (grade === 'again') setDeck((d) => [...d, current]);
      setIdx((i) => i + 1);
      setRevealed(false);
      await reviewQA(current.id, grade);
    },
    [current]
  );

  // Klavye: Boşluk/Enter cevabı gösterir; 1/← bilemedim, 2/→ bildim, 3 kolay; Esc kapatır
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.study .image-viewer')) return;
        onClose();
        return;
      }
      if (!current || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        setRevealed(true);
      } else if (revealed && (e.key === '1' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        answer('again');
      } else if (revealed && (e.key === '2' || e.key === 'ArrowRight')) {
        e.preventDefault();
        answer('good');
      } else if (revealed && e.key === '3') {
        e.preventDefault();
        answer('easy');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current, revealed, answer, onClose]);

  // Arka plandaki sayfa kaymasın
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => (document.body.style.overflow = prev);
  }, []);

  return createPortal(
    <div className="study" role="dialog" aria-label={t('study.aria')}>
      <div className="study-top">
        <span className="study-title">
          <GraduationCap size={18} /> {section.name}
        </span>
        {deck && !done && (
          <div className="study-progress" aria-label={`${idx + 1} / ${deck.length}`}>
            <div className="study-bar">
              <span style={{ width: `${(idx / deck.length) * 100}%` }} />
            </div>
            <span className="study-count">
              {idx + 1} / {deck.length}
            </span>
          </div>
        )}
        <button className="icon-btn" title={t('study.closeTip')} onClick={onClose}>
          <X size={19} />
        </button>
      </div>

      <div className="study-body">
        {!deck && all && (
          <Setup
            counts={counts}
            filter={activeFilter}
            setFilter={setFilter}
            orderMode={orderMode}
            setOrderMode={setOrderMode}
            onStart={() => {
              const now = Date.now();
              const f = FILTERS.find((x) => x.id === activeFilter);
              start(all.filter((q) => f.test(q, now)));
            }}
          />
        )}
        {current && <Card key={current.id + ':' + idx} qa={current} revealed={revealed} onReveal={() => setRevealed(true)} onAnswer={answer} />}
        {done && (
          <Summary
            results={results}
            live={live}
            onRetryWrong={() => start(results.filter((r) => r.grade === 'again').map((r) => live.get(r.id) || r.qa))}
            onRestart={() => setDeck(null)}
            onClose={onClose}
          />
        )}
      </div>
    </div>,
    document.body
  );
}

function Setup({ counts, filter, setFilter, orderMode, setOrderMode, onStart }) {
  const { t } = useT();
  const n = counts[filter];
  const curOrder = ORDERS.find((o) => o.id === orderMode) || ORDERS[0];
  return (
    <div className="study-setup">
      <div className="study-setup-icon">
        <GraduationCap size={26} />
      </div>
      <h2>{t('study.heading')}</h2>
      <p className="muted">{t('srs.desc')}</p>
      <div className="study-label">{t('study.whichQuestions')}</div>
      <div className="study-options">
        {FILTERS.map((f) => (
          <button key={f.id} className={'study-opt' + (filter === f.id ? ' on' : '') + ' f-' + f.id} onClick={() => setFilter(f.id)} disabled={!counts[f.id]}>
            {f.icon && <f.icon size={14} />}
            {t(f.labelKey)}
            <span className="study-opt-n">{counts[f.id]}</span>
          </button>
        ))}
      </div>
      <div className="study-label">{t('study.orderLabel')}</div>
      <div className="study-order-seg">
        {ORDERS.map((o) => (
          <button key={o.id} type="button" className={'study-order-opt' + (orderMode === o.id ? ' on' : '')} onClick={() => setOrderMode(o.id)}>
            <o.icon size={14} /> {t(o.labelKey)}
          </button>
        ))}
      </div>
      <div className="study-order-hint muted small">{t(curOrder.hintKey)}</div>
      <button className="btn primary lg study-start" disabled={!n} onClick={onStart} autoFocus>
        {n ? t('study.startCount', { n }) : t('study.emptyChoice')}
      </button>
    </div>
  );
}

function Card({ qa, revealed, onReveal, onAnswer }) {
  const { t } = useT();
  const spanLabel = useSpanLabel();
  const imgUrl = useObjectURL(qa.image);
  const [zoomed, setZoomed] = useState(false);
  // Her düğmenin altında bir sonraki tekrara kalan süre
  const hints = useMemo(() => previewAll(qa, Date.now()), [qa]);
  return (
    <div className="study-card-wrap">
      {(qa.trail?.length > 0 || qa.page) && (
        <div className="study-where">
          {qa.trail?.length > 0 && <span>{qa.trail.join(' › ')}</span>}
          {qa.page && (
            <span className="study-page">
              <FileText size={12} /> {t('common.pageShort')} {qa.page}
            </span>
          )}
        </div>
      )}
      <div className="study-card">
        {qa.question && <div className="study-q">{qa.question}</div>}
        {imgUrl && <img className="study-img" src={imgUrl} alt={t('qa.imageAlt')} onClick={() => setZoomed(true)} />}
        {revealed ? (
          <div className="study-a">
            <Markdown>{qa.answer}</Markdown>
          </div>
        ) : (
          <button className="btn lg study-reveal" onClick={onReveal}>
            <Eye size={17} /> {t('study.reveal')} <kbd>{t('study.spaceKey')}</kbd>
          </button>
        )}
      </div>
      {revealed && (
        <div className="study-judge srs-judge">
          {GRADE_BUTTONS.map((b) => {
            const span = spanLabel(hints[b.grade]);
            return (
              <button key={b.grade} className={'btn lg ' + b.cls} title={t('srs.nextTip', { span })} onClick={() => onAnswer(b.grade)}>
                <span className="srs-judge-main">
                  <b.icon size={17} /> {t(b.labelKey)} <kbd>{b.key}</kbd>
                </span>
                <span className="srs-hint">{span}</span>
              </button>
            );
          })}
        </div>
      )}
      {zoomed && imgUrl && (
        <div className="image-viewer" onClick={() => setZoomed(false)}>
          <img src={imgUrl} alt="" />
        </div>
      )}
    </div>
  );
}

// Turda çalışılan kartların bir sonraki tekrarlarının dağılımı: bugün / yarın / bu hafta / daha sonra
function forecast(cards, now = Date.now()) {
  const limits = [
    ['today', endOfDay(now)],
    ['tomorrow', endOfDay(addDays(now, 1))],
    ['week', endOfDay(addDays(now, 6))],
    ['later', Infinity],
  ];
  const out = Object.fromEntries(limits.map(([k]) => [k, 0]));
  for (const c of cards) {
    if (c?.due == null) continue;
    out[limits.find(([, lim]) => c.due <= lim)[0]]++;
  }
  return limits.map(([k]) => [k, out[k]]).filter(([, n]) => n > 0);
}

function Summary({ results, live, onRetryWrong, onRestart, onClose }) {
  const { t, lang } = useT();
  const ok = results.filter((r) => r.grade !== 'again').length;
  const wrong = results.length - ok;
  const pct = results.length ? Math.round((ok / results.length) * 100) : 0;
  const upcoming = forecast(results.map((r) => live.get(r.id)));
  return (
    <div className="study-setup study-summary">
      <div className="study-setup-icon">
        <Trophy size={26} />
      </div>
      <h2>{t('study.doneTitle')}</h2>
      <div className="study-score">{lang === 'tr' ? `%${pct}` : `${pct}%`}</div>
      <div className="study-tally">
        <span className="t-known">
          <CircleCheck size={16} /> {t('study.knewCount', { n: ok })}
        </span>
        <span className="t-review">
          <RotateCcw size={16} /> {t('study.wrongCount', { n: wrong })}
        </span>
      </div>
      {upcoming.length > 0 && (
        <div className="srs-forecast">
          <span className="srs-forecast-title">
            <CalendarClock size={14} /> {t('srs.scheduleTitle')}
          </span>
          {upcoming.map(([k, n]) => (
            <span key={k} className="srs-forecast-chip">
              {t('srs.when.' + k)} <b>{n}</b>
            </span>
          ))}
        </div>
      )}
      {wrong > 0 && (
        <ul className="study-wrong">
          {results
            .filter((r) => r.grade === 'again')
            .map((r, i) => (
              <li key={i}>{r.qa.question || t('common.imageQuestion')}</li>
            ))}
        </ul>
      )}
      <div className="study-actions">
        {wrong > 0 && (
          <button className="btn primary lg" onClick={onRetryWrong} autoFocus>
            <Repeat size={17} /> {t('study.retryWrong')}
          </button>
        )}
        <button className="btn lg" onClick={onRestart} autoFocus={wrong === 0}>
          {t('study.newRound')}
        </button>
        <button className="btn ghost lg" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </div>
  );
}
