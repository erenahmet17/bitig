import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { t } from './i18n.js';

// Tarayıcının çirkin confirm/alert pencereleri yerine uygulama içi diyalog ve bildirimler.
// Kullanım: await ask({ title, message, buttons: [{ label, value, variant }] })

let pushDialog = null;
let pushToast = null;

export function ask(options) {
  return new Promise((resolve) => pushDialog?.({ ...options, resolve }));
}

export function confirmDanger({ title, message, confirmLabel }) {
  return ask({
    title,
    message,
    tone: 'danger',
    buttons: [
      { label: t('common.cancel'), value: false },
      { label: confirmLabel || t('common.delete'), value: true, variant: 'danger' },
    ],
  });
}

export function toast(message, tone = 'success') {
  pushToast?.({ id: Math.random(), message, tone });
}

export function UIHost() {
  const [dialog, setDialog] = useState(null);
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    pushDialog = setDialog;
    pushToast = (t) => {
      setToasts((list) => [...list, t]);
      setTimeout(() => setToasts((list) => list.filter((x) => x.id !== t.id)), 2600);
    };
    return () => {
      pushDialog = null;
      pushToast = null;
    };
  }, []);

  return (
    <>
      {dialog && <Dialog {...dialog} onClose={() => setDialog(null)} />}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={'toast ' + t.tone}>
            {t.tone === 'error' ? <AlertTriangle size={16} /> : <CheckCircle2 size={16} />}
            {t.message}
          </div>
        ))}
      </div>
    </>
  );
}

// Küçük açılır menü (⋯). items: [{ label, icon: Icon, onClick, danger, disabled } | { sep: true } | { heading }]
export function Menu({ label, icon, items, buttonClassName = 'icon-btn' }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const visible = items.filter(Boolean);

  const focusItem = (dir) => {
    const els = [...(menuRef.current?.querySelectorAll('.menu-item:not(:disabled)') || [])];
    if (!els.length) return;
    const i = els.indexOf(document.activeElement);
    const next = dir === 'first' ? 0 : dir === 'last' ? els.length - 1 : (i + dir + els.length) % els.length;
    els[next].focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => wrapRef.current && !wrapRef.current.contains(e.target) && setOpen(false);
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    requestAnimationFrame(() => focusItem('first'));
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  // Dar ekranda menü ekrandan taşmasın: gerekirse yatayda kaydır
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!open || !el) return;
    el.style.right = '';
    const r = el.getBoundingClientRect();
    const pad = 8;
    let shift = 0;
    if (r.left < pad) shift = pad - r.left;
    else if (r.right > window.innerWidth - pad) shift = window.innerWidth - pad - r.right;
    if (shift) el.style.right = -shift + 'px';
  }, [open]);

  const onMenuKey = (e) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), focusItem(1));
    else if (e.key === 'ArrowUp') (e.preventDefault(), focusItem(-1));
    else if (e.key === 'Home') (e.preventDefault(), focusItem('first'));
    else if (e.key === 'End') (e.preventDefault(), focusItem('last'));
    else if (e.key === 'Tab') setOpen(false);
  };

  return (
    <div className="menu-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        className={buttonClassName}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon}
      </button>
      {open && (
        <div className="menu" role="menu" aria-label={label} ref={menuRef} onKeyDown={onMenuKey}>
          {visible.map((it, i) =>
            it.sep ? (
              <div key={i} className="menu-sep" role="separator" />
            ) : it.heading ? (
              <div key={i} className="menu-label" role="presentation">
                {it.heading}
              </div>
            ) : (
              <button
                key={i}
                role="menuitem"
                className={'menu-item' + (it.danger ? ' danger' : '')}
                disabled={it.disabled}
                onClick={() => {
                  setOpen(false);
                  it.onClick?.();
                }}
              >
                {it.icon && <it.icon size={16} />}
                <span className="menu-item-text">{it.label}</span>
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

function Dialog({ title, message, buttons, tone, resolve, onClose }) {
  const primaryRef = useRef(null);
  const close = (value) => {
    resolve(value);
    onClose();
  };

  useEffect(() => {
    primaryRef.current?.focus();
    const onKey = (e) => e.key === 'Escape' && close(undefined);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const Icon = tone === 'danger' ? AlertTriangle : Info;

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close(undefined)}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div className={'modal-icon ' + (tone || '')}>
          <Icon size={20} aria-hidden="true" />
        </div>
        <div className="modal-body">
          <h2 id="modal-title">{title}</h2>
          {message && <div className="modal-message">{message}</div>}
        </div>
        <div className="modal-actions">
          {buttons.map((b, i) => (
            <button
              key={i}
              ref={i === buttons.length - 1 ? primaryRef : null}
              className={b.variant === 'danger' ? 'btn danger-solid' : b.variant === 'primary' ? 'btn primary' : 'btn'}
              onClick={() => close(b.value)}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
