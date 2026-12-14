import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { Button, Field, Textarea, cx } from './core';
import { useClickOutside } from '../lib/hooks';

const spring = { type: 'spring', stiffness: 420, damping: 38 } as const;

function useEscape(open: boolean, fn: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && fn();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [open, fn]);
}
function useFocusTrap(open: boolean, ref: React.RefObject<HTMLElement>) {
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement;
    const t = setTimeout(() => { const f = ref.current?.querySelector<HTMLElement>('[autofocus], input:not([type=hidden]), select, textarea, button:not([data-close])'); f?.focus(); }, 60);
    return () => { clearTimeout(t); prev?.focus?.(); };
  }, [open, ref]);
}

/** Panel lateral (400–720 px; pantalla completa en móvil). Avisa si hay cambios sin guardar. */
export function Drawer({ open, onClose, title, children, footer, wide, dirty, headerExtra }: { open: boolean; onClose: () => void; title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean; dirty?: boolean; headerExtra?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const tryClose = useCallback(() => { if (!dirty || window.confirm('Tienes cambios sin guardar. ¿Descartarlos?')) onClose(); }, [dirty, onClose]);
  useEscape(open, tryClose);
  useFocusTrap(open, ref);
  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="backdrop" onClick={tryClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
          <motion.aside ref={ref} className={cx('drawer', wide && 'wide')} role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined}
            initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={spring}>
            <header className="drawer-head">
              <h2>{title}</h2>
              {headerExtra}
              <button type="button" className="icon-btn" data-close aria-label="Cerrar" onClick={tryClose}><X size={18} /></button>
            </header>
            <div className="drawer-body">{children}</div>
            {footer && <footer className="drawer-foot">{footer}</footer>}
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function Modal({ open, onClose, title, children, footer, lg, icon }: { open: boolean; onClose: () => void; title: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode; lg?: boolean; icon?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(open, onClose);
  useFocusTrap(open, ref);
  return createPortal(
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="backdrop" style={{ zIndex: 94 }} onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <div className="modal-wrap">
            <motion.div ref={ref} className={cx('modal', lg && 'lg')} role="dialog" aria-modal="true" initial={{ opacity: 0, scale: 0.94, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 8 }} transition={spring}>
              <div className="modal-head">{icon}<h2 style={{ flex: 1, fontSize: 18 }}>{title}</h2><button type="button" className="icon-btn" data-close aria-label="Cerrar" onClick={onClose}><X size={18} /></button></div>
              <div className="modal-body">{children}</div>
              {footer && <div className="modal-foot">{footer}</div>}
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

// ---------- Confirmación (solo para acciones destructivas o irreversibles) ----------
type ConfirmOpts = { title: string; body?: React.ReactNode; confirmLabel?: string; danger?: boolean; reason?: { label: string; required?: boolean } };
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<false | { reason: string }>>(async () => false);
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (v: any) => void }) | null>(null);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<false | { reason: string }>((resolve) => { setReason(''); setErr(null); setState({ ...o, resolve }); }), []);
  const close = (v: any) => { state?.resolve(v); setState(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      {children}
      <Modal open={!!state} onClose={() => close(false)} title={state?.title}
        icon={<span style={{ color: state?.danger ? 'var(--c-danger)' : 'var(--c-accent)', marginTop: 2 }}>{state?.danger ? <AlertTriangle size={22} /> : <Info size={22} />}</span>}
        footer={<>
          <Button variant="subtle" onClick={() => close(false)}>Cancelar</Button>
          <Button variant={state?.danger ? 'danger' : 'primary'} onClick={() => { if (state?.reason?.required && !reason.trim()) { setErr('Indica el motivo.'); return; } close({ reason: reason.trim() }); }}>{state?.confirmLabel || 'Confirmar'}</Button>
        </>}>
        {state?.body && <div className="muted" style={{ marginBottom: state?.reason ? 14 : 0 }}>{state.body}</div>}
        {state?.reason && <Field label={state.reason.label} required={state.reason.required} error={err}>{(id) => <Textarea id={id} autoFocus value={reason} onChange={(e) => { setReason(e.target.value); setErr(null); }} invalid={!!err} rows={3} />}</Field>}
      </Modal>
    </ConfirmCtx.Provider>
  );
}

// ---------- Menú desplegable ----------
export type MenuItem = { label: React.ReactNode; icon?: React.ReactNode; onClick?: () => void; danger?: boolean; disabled?: boolean } | 'sep' | { section: string };
export function Menu({ trigger, items, align = 'right' }: { trigger: (p: { open: boolean; toggle: () => void }) => React.ReactNode; items: MenuItem[]; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);
  useEscape(open, () => setOpen(false));
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-flex' }}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      <AnimatePresence>
        {open && (
          <motion.div className="menu" role="menu" style={{ top: 'calc(100% + 6px)', [align]: 0, transformOrigin: align === 'right' ? 'top right' : 'top left' }}
            initial={{ opacity: 0, scale: 0.92, y: -6 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.95, y: -4 }} transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}>
            {items.map((it, i) => it === 'sep' ? <div key={i} className="menu-sep" /> : 'section' in it ? <div key={i} className="menu-label">{it.section}</div> : (
              <motion.button key={i} type="button" role="menuitem" className={cx('menu-item', it.danger && 'danger')} disabled={it.disabled}
                initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.02 }}
                onClick={() => { setOpen(false); it.onClick?.(); }}>{it.icon}{it.label}</motion.button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------- Toasts con "Deshacer" (5 s) ----------
type Toast = { id: number; kind: 'success' | 'error' | 'info' | 'warning'; title: string; body?: string; action?: { label: string; onClick: () => void }; ms: number };
type ToastApi = { success: (t: string, o?: Partial<Toast>) => void; error: (t: string, o?: Partial<Toast>) => void; info: (t: string, o?: Partial<Toast>) => void; warning: (t: string, o?: Partial<Toast>) => void };
const ToastCtx = createContext<ToastApi>(null as any);
export const useToast = () => useContext(ToastCtx);
const ICONS = { success: CheckCircle2, error: XCircle, info: Info, warning: AlertTriangle };
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const remove = useCallback((id: number) => setItems((x) => x.filter((t) => t.id !== id)), []);
  const push = useCallback((kind: Toast['kind']) => (title: string, o: Partial<Toast> = {}) => {
    const id = Date.now() + Math.random();
    const ms = o.ms ?? (kind === 'error' ? 7000 : 5000);
    setItems((x) => [...x.slice(-3), { id, kind, title, ms, ...o }]);
    setTimeout(() => remove(id), ms);
  }, [remove]);
  const api = React.useMemo(() => ({ success: push('success'), error: push('error'), info: push('info'), warning: push('warning') }), [push]);
  return (
    <ToastCtx.Provider value={api}>
      {children}
      {createPortal(
        <div className="toasts" aria-live="polite" aria-atomic="false">
          <AnimatePresence initial={false}>
            {items.map((t) => { const I = ICONS[t.kind]; return (
              <motion.div key={t.id} layout className={cx('toast', t.kind)} role={t.kind === 'error' ? 'alert' : 'status'}
                initial={{ opacity: 0, x: 40, scale: 0.96 }} animate={{ opacity: 1, x: 0, scale: 1 }} exit={{ opacity: 0, x: 60, transition: { duration: 0.18 } }} transition={spring}>
                <span className="toast-icon"><I size={20} /></span>
                <div className="grow"><div className="bold">{t.title}</div>{t.body && <div className="small muted">{t.body}</div>}</div>
                {t.action && <button type="button" className="link" onClick={() => { t.action!.onClick(); remove(t.id); }}>{t.action.label}</button>}
                <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Cerrar" onClick={() => remove(t.id)}><X size={14} /></button>
                <motion.span className="toast-bar" style={{ width: '100%', color: 'inherit' }} initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: t.ms / 1000, ease: 'linear' }} />
              </motion.div>
            ); })}
          </AnimatePresence>
        </div>, document.body)}
    </ToastCtx.Provider>
  );
}
