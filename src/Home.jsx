import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarClock, Sparkles, Flame, GraduationCap, CalendarDays, X, ChevronRight, TriangleAlert, Target } from 'lucide-react';
import { db, ROOT, setExamDate } from './db.js';
import { useT } from './i18n.js';
import { isDue, isNew, dayKey, dayDiff, addDays, startOfDay } from './srs.js';
import StudyMode from './Study.jsx';
import './i18n/srs.js';
import './home.css';

// 'YYYY-AA-GG' → yerel gece yarısı (ms); geçersizse null
function parseISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]).getTime() : null;
}

// Ana sayfa: bugünkü tekrarlar, seri, son 14 günün etkinliği, dersler ve zorlanılan sorular.
// onSelect(id): bölümü açar; onOpenQA(qa): soruyu kendi bölümünde açar
export default function Home({ tree, onSelect, onOpenQA }) {
  const { t, lang } = useT();
  const qas = useLiveQuery(() => db.qas.toArray(), []);
  const reviewTimes = useLiveQuery(() => db.reviews.orderBy('at').keys(), []);
  const [study, setStudy] = useState(null); // { section, filter }

  // Sayfa açık kalırsa vadeler ve "bugün" dakikada bir yenilensin
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(id);
  }, []);

  const courses = tree.children.get(ROOT) || [];

  // Her bölüm → bağlı olduğu ders; ayrıca ders adından başlayan yol
  const courseOf = useMemo(() => {
    const m = new Map();
    const walk = (courseId, id, trail) => {
      m.set(id, { courseId, trail });
      for (const c of tree.children.get(id) || []) walk(courseId, c.id, [...trail, c.name]);
    };
    for (const c of courses) walk(c.id, c.id, [c.name]);
    return m;
  }, [tree, courses]);

  const stats = useMemo(() => {
    const per = new Map(courses.map((c) => [c.id, { total: 0, due: 0, fresh: 0, review: 0, known: 0 }]));
    for (const q of qas || []) {
      const s = per.get(courseOf.get(q.sectionId)?.courseId);
      if (!s) continue;
      s.total++;
      if (isDue(q, now)) s.due++;
      if (isNew(q)) s.fresh++;
      if (q.status === 'review') s.review++;
      if (q.status === 'known') s.known++;
    }
    let due = 0;
    let fresh = 0;
    for (const s of per.values()) {
      due += s.due;
      fresh += s.fresh;
    }
    return { per, due, fresh };
  }, [qas, courses, courseOf, now]);

  // Günlük tekrar sayıları → seri ve 14 günlük grafik
  const activity = useMemo(() => {
    const byDay = new Map();
    for (const at of reviewTimes || []) {
      const k = dayKey(at);
      byDay.set(k, (byDay.get(k) || 0) + 1);
    }
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const ts = addDays(now, -i);
      days.push({ ts, n: byDay.get(dayKey(ts)) || 0 });
    }
    // Bugün henüz tekrar yapılmadıysa seri dünden itibaren sayılır (bozulmuş sayılmaz)
    let streak = 0;
    let d = byDay.has(dayKey(now)) ? 0 : -1;
    while (byDay.has(dayKey(addDays(now, d)))) {
      streak++;
      d--;
    }
    return { days, streak, today: byDay.get(dayKey(now)) || 0, max: Math.max(1, ...days.map((x) => x.n)) };
  }, [reviewTimes, now]);

  // En çok unutulan 5 soru
  const struggled = useMemo(
    () =>
      (qas || [])
        .filter((q) => (q.lapses || 0) > 0 && courseOf.has(q.sectionId))
        .sort((a, b) => b.lapses - a.lapses || (a.ease ?? 2.5) - (b.ease ?? 2.5))
        .slice(0, 5),
    [qas, courseOf]
  );

  if (!qas) return null;

  const openStudy = (section, s) => setStudy({ section, filter: s.due ? 'due' : s.fresh ? 'new' : undefined });
  const dateFmt = (ts, opts) => new Date(ts).toLocaleDateString(lang === 'tr' ? 'tr-TR' : 'en-US', opts);

  return (
    <div className="home">
      <header className="home-head">
        <h1>{t('home.today')}</h1>
        <span className="muted">{dateFmt(now, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
      </header>

      <div className="home-top">
        <section className="home-card home-today">
          <div className="home-nums">
            <div className="home-num">
              <span className="home-num-v t-accent">
                <CalendarClock size={18} /> {stats.due}
              </span>
              <span className="home-num-l">{t('home.dueNow')}</span>
            </div>
            <div className="home-num">
              <span className="home-num-v">
                <Sparkles size={18} /> {stats.fresh}
              </span>
              <span className="home-num-l">{t('home.newCards')}</span>
            </div>
          </div>
          {stats.due || stats.fresh ? (
            <button className="btn primary lg home-start" onClick={() => openStudy({ id: ROOT, name: t('srs.allCourses') }, stats)}>
              <GraduationCap size={18} /> {stats.due ? t('home.start') : t('home.startNew')}
            </button>
          ) : (
            <p className="home-done">{t('home.allDone')}</p>
          )}
          {activity.today > 0 && <p className="muted small home-reviewed">{t('home.reviewedToday', { n: activity.today })}</p>}
        </section>

        <section className="home-card home-activity">
          <div className={'home-streak' + (activity.streak ? ' on' : '')} title={t('home.streakTip')}>
            <Flame size={18} /> {activity.streak ? t('home.streak', { n: activity.streak }) : t('home.streakNone')}
          </div>
          <div className="home-label">{t('home.activity')}</div>
          <div className="home-bars" role="img" aria-label={t('home.activity')}>
            {activity.days.map((d) => {
              const tip = t('home.activityTip', { date: dateFmt(d.ts, { day: 'numeric', month: 'short' }), n: d.n });
              return (
                <div key={d.ts} className={'home-bar' + (d.ts === startOfDay(now) ? ' today' : '')} title={tip}>
                  <span style={{ height: d.n ? `${Math.max(8, (d.n / activity.max) * 100)}%` : 0 }} />
                </div>
              );
            })}
          </div>
          <div className="home-bars-axis muted">
            <span>{dateFmt(activity.days[0].ts, { day: 'numeric', month: 'short' })}</span>
            <span>{dateFmt(now, { day: 'numeric', month: 'short' })}</span>
          </div>
        </section>
      </div>

      <h2 className="home-h2">{t('home.courses')}</h2>
      <div className="home-courses">
        {courses.map((c) => (
          <CourseCard key={c.id} course={c} s={stats.per.get(c.id)} now={now} onOpen={() => onSelect(c.id)} onStudy={() => openStudy(c, stats.per.get(c.id))} />
        ))}
      </div>

      {struggled.length > 0 && (
        <>
          <h2 className="home-h2">
            <TriangleAlert size={16} /> {t('home.struggled')}
          </h2>
          <ul className="home-card home-hard">
            {struggled.map((q) => (
              <li key={q.id}>
                <button onClick={() => onOpenQA(q)}>
                  <span className="home-hard-q">{q.question || t('common.imageQuestion')}</span>
                  <span className="home-hard-meta muted">
                    <span className="home-hard-where">{courseOf.get(q.sectionId).trail.join(' › ')}</span>
                    <span className="home-hard-n">{t('home.lapses', { n: q.lapses })}</span>
                  </span>
                  <ChevronRight size={16} className="home-hard-go" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {study && <StudyMode section={study.section} tree={tree} initialFilter={study.filter} onClose={() => setStudy(null)} />}
    </div>
  );
}

function CourseCard({ course, s, now, onOpen, onStudy }) {
  const { t } = useT();
  const [editing, setEditing] = useState(false);
  const exam = parseISODate(course.examDate);
  const daysLeft = exam != null ? dayDiff(now, exam) : null;
  const pending = s.due + s.fresh;
  // Vadesi gelen + yeni soruları sınava kadar eşit dağıt
  const target = daysLeft != null && daysLeft >= 0 && pending > 0 ? Math.ceil(pending / Math.max(1, daysLeft)) : null;
  const pct = (n) => (s.total ? (n / s.total) * 100 : 0);

  const examLabel =
    daysLeft == null ? null : daysLeft < 0 ? t('home.examPast') : daysLeft === 0 ? t('home.examToday') : daysLeft === 1 ? t('home.examTomorrow') : t('home.examIn', { n: daysLeft });

  return (
    <article className="home-card home-course">
      <div className="home-course-head">
        <button className="home-course-name" onClick={onOpen} title={t('home.openCourse')}>
          {course.name}
        </button>
        <button className="btn sm" onClick={onStudy} disabled={!s.total} title={t('home.studyTip')}>
          <GraduationCap size={15} /> {t('home.study')}
        </button>
      </div>
      <div className="home-course-meta">
        <span>{t('home.questions', { n: s.total })}</span>
        {s.due > 0 && <span className="t-accent">{t('home.due', { n: s.due })}</span>}
        {s.review > 0 && <span className="t-review">{t('home.review', { n: s.review })}</span>}
      </div>
      <div className="home-progress" title={t('home.progress', { known: s.known, total: s.total })}>
        <span className="hp-known" style={{ width: `${pct(s.known)}%` }} />
        <span className="hp-review" style={{ width: `${pct(s.review)}%` }} />
      </div>
      <div className="home-course-progress muted small">{t('home.progress', { known: s.known, total: s.total })}</div>

      <div className="home-exam">
        {exam != null || editing ? (
          <>
            {examLabel && <span className={'home-exam-chip' + (daysLeft != null && daysLeft >= 0 && daysLeft <= 7 ? ' soon' : '')}>{examLabel}</span>}
            {target != null && (
              <span className="home-target" title={t('home.dailyTargetTip')}>
                <Target size={13} /> {t('home.dailyTarget', { n: target })}
              </span>
            )}
            <span className="home-exam-edit">
              <input
                type="date"
                className="home-date"
                aria-label={t('home.examDate')}
                value={course.examDate || ''}
                autoFocus={editing && exam == null}
                onChange={(e) => setExamDate(course.id, e.target.value)}
                onBlur={() => setEditing(false)}
              />
              {exam != null && (
                <button className="icon-btn home-exam-clear" title={t('home.examClear')} onClick={() => setExamDate(course.id, null)}>
                  <X size={14} />
                </button>
              )}
            </span>
          </>
        ) : (
          <button className="home-exam-add" onClick={() => setEditing(true)}>
            <CalendarDays size={14} /> {t('home.examSet')}
          </button>
        )}
      </div>
    </article>
  );
}
