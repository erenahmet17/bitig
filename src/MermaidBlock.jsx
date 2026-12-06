import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Code, Copy, Workflow } from 'lucide-react';
import { useT } from './i18n.js';
import './i18n/backup.js';
import './mermaid.css';

// Mermaid büyük bir paket: yalnızca sayfada ```mermaid bloğu görününce yüklenir (tek sefer).
let mermaidPromise = null;
function loadMermaid() {
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid')
      .then((m) => m.default)
      .catch((e) => {
        mermaidPromise = null; // (ör. internetsizken) bir sonraki denemede yeniden yüklensin
        throw e;
      });
  }
  return mermaidPromise;
}

// mermaid.initialize genel bir ayar olduğu için çizimler sırayla yapılır
let queue = Promise.resolve();
let seq = 0;
let initializedTheme = null;

function renderDiagram(code, theme) {
  const job = queue.then(async () => {
    const mermaid = await loadMermaid();
    if (initializedTheme !== theme) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: theme === 'dark' ? 'dark' : 'default',
        fontFamily: getComputedStyle(document.body).fontFamily || undefined,
      });
      initializedTheme = theme;
    }
    const id = 'bitig-mermaid-' + ++seq;
    try {
      await mermaid.parse(code); // sözdizimi hatasında fırlatır
      const { svg } = await mermaid.render(id, code);
      return svg;
    } finally {
      // Başarısız çizimlerde mermaid <body>'ye geçici öğe bırakabiliyor
      document.getElementById('d' + id)?.remove();
      document.getElementById(id)?.remove();
    }
  });
  queue = job.catch(() => {});
  return job;
}

// <html data-theme="dark|light"> değişince diyagram yeniden çizilsin
function useDocTheme() {
  const [theme, setTheme] = useState(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme) || 'light');
  useEffect(() => {
    const el = document.documentElement;
    const sync = () => setTheme(el.dataset.theme || 'light');
    sync();
    const obs = new MutationObserver(sync);
    obs.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

// İlk render (ve renderToStaticMarkup ile yapılan dışa aktarım) her zaman düz kod bloğudur;
// diyagram yalnızca tarayıcıda, effect içinde çizilir.
export default function MermaidBlock({ code }) {
  const { t } = useT();
  const theme = useDocTheme();
  const [result, setResult] = useState({ svg: null, error: null });
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    // Düzenlerken her tuşta yeniden çizmesin
    const timer = setTimeout(() => {
      renderDiagram(code, theme).then(
        (svg) => alive && setResult({ svg, error: null }),
        (e) => {
          if (!alive) return;
          console.warn('Mermaid:', e);
          setResult({ svg: null, error: e?.message || String(e) });
        }
      );
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [code, theme]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };

  const failed = !!result.error;
  const loading = !result.svg && !failed;
  const showCode = showSource || !result.svg;

  return (
    <div className={'code-block mermaid-block' + (failed ? ' failed' : '') + (loading ? ' loading' : '')}>
      <div className="code-bar">
        <span className="code-lang">
          mermaid
          {loading && <span className="mermaid-status"> · {t('mermaid.loading')}</span>}
        </span>
        <span className="mermaid-actions">
          {result.svg && (
            <button
              type="button"
              className="code-copy"
              onClick={() => setShowSource((s) => !s)}
              title={showSource ? t('mermaid.showDiagramTitle') : t('mermaid.showSourceTitle')}
              aria-pressed={showSource}
            >
              {showSource ? <Workflow size={13} /> : <Code size={13} />}
              <span>{showSource ? t('mermaid.showDiagram') : t('mermaid.showSource')}</span>
            </button>
          )}
          <button type="button" className={'code-copy' + (copied ? ' ok' : '')} onClick={copy} title={copied ? t('common.copied') : t('common.copy')}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? t('common.copied') : t('common.copy')}</span>
          </button>
        </span>
      </div>
      {failed && (
        <div className="mermaid-note" title={result.error}>
          <AlertTriangle size={13} /> {t('mermaid.failed')}
        </div>
      )}
      {showCode ? (
        <pre>
          <code className="language-mermaid">{code}</code>
        </pre>
      ) : (
        <div className="mermaid-diagram" role="img" aria-label={t('mermaid.diagram')} dangerouslySetInnerHTML={{ __html: result.svg }} />
      )}
    </div>
  );
}
