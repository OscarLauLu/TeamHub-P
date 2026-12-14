import React, { forwardRef, useId, useRef } from 'react';
import { motion } from 'framer-motion';
import { AlertCircle, ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { initials, PRIORITY_LABEL, STATUS_LABEL } from '../lib/format';
import { useCountUp } from '../lib/hooks';

const cx = (...c: any[]) => c.filter(Boolean).join(' ');
export { cx };

// ---------- Botón con efecto ripple, estado de carga y variantes ----------
type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'subtle' | 'danger' | 'danger-subtle'; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: React.ReactNode; block?: boolean; iconOnly?: boolean };
export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button({ variant = 'secondary', size = 'md', loading, icon, block, iconOnly, className, children, onClick, disabled, type = 'button', ...rest }, ref) {
  const local = useRef<HTMLButtonElement>(null);
  const el = (ref as any) || local;
  const ripple = (e: React.MouseEvent<HTMLButtonElement>) => {
    const b = e.currentTarget; const r = b.getBoundingClientRect(); const s = Math.max(r.width, r.height);
    const span = document.createElement('span'); span.className = 'ripple';
    span.style.cssText = `width:${s}px;height:${s}px;left:${e.clientX - r.left - s / 2}px;top:${e.clientY - r.top - s / 2}px`;
    b.appendChild(span); setTimeout(() => span.remove(), 600);
  };
  return (
    <button ref={el} type={type} disabled={disabled || loading} aria-busy={loading || undefined}
      className={cx('btn', `btn-${variant}`, size !== 'md' && size, block && 'block', iconOnly && 'icon', loading && 'loading', className)}
      onClick={(e) => { ripple(e); onClick?.(e); }} {...rest}>
      {loading ? <span className="spinner" aria-hidden /> : icon}
      {children !== undefined && !iconOnly && <span className="btn-label">{children}</span>}
    </button>
  );
});

// ---------- Campos de formulario ----------
type FieldProps = { label?: React.ReactNode; required?: boolean; hint?: React.ReactNode; error?: string | null; children: (id: string) => React.ReactNode; className?: string };
export function Field({ label, required, hint, error, children, className }: FieldProps) {
  const id = useId();
  return (
    <div className={cx('field', className)}>
      {label && <label className="field-label" htmlFor={id}>{label}{required && <span className="req" aria-hidden>*</span>}</label>}
      {children(id)}
      {error ? <span className="field-error" role="alert"><AlertCircle size={13} />{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}
export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(function Input({ invalid, className, ...p }, ref) {
  return <input ref={ref} className={cx('input', invalid && 'invalid', className)} aria-invalid={invalid || undefined} {...p} />;
});
export function Select({ invalid, className, children, ...p }: React.SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }) {
  return <select className={cx('select', invalid && 'invalid', className)} aria-invalid={invalid || undefined} {...p}>{children}</select>;
}
export function Textarea({ invalid, className, ...p }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return <textarea className={cx('textarea', invalid && 'invalid', className)} aria-invalid={invalid || undefined} {...p} />;
}
export function Checkbox({ checked, onChange, label, round, disabled, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; round?: boolean; disabled?: boolean; ariaLabel?: string }) {
  return (
    <label className={cx('check', round && 'round')} onClick={(e) => e.stopPropagation()}>
      <input type="checkbox" checked={!!checked} disabled={disabled} aria-label={ariaLabel} onChange={(e) => onChange(e.target.checked)} />
      <span className="box"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M5 12.5 10 17.5 19 7.5" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
      {label && <span>{label}</span>}
    </label>
  );
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="switch">
      <input type="checkbox" role="switch" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="track"><span className="thumb" /></span>
      {label && <span>{label}</span>}
    </label>
  );
}
/** Control segmentado con indicador animado (layoutId). */
export function Segmented<T extends string>({ value, onChange, options, id }: { value: T; onChange: (v: T) => void; options: { value: T; label: React.ReactNode; icon?: React.ReactNode }[]; id: string }) {
  return (
    <div className="segmented" role="group">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {value === o.value && <motion.span layoutId={`seg-${id}`} className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- Chips ----------
export const StatusChip = ({ status, sm }: { status: string; sm?: boolean }) => <span className={cx('chip status', sm && 'sm', `st-${status === 'TODO' ? 'PENDING' : status}`)}>{STATUS_LABEL[status] || status}</span>;
export const PriorityChip = ({ priority, sm }: { priority: string; sm?: boolean }) => <span className={cx('chip', sm && 'sm', `prio-${priority}`)}>{PRIORITY_LABEL[priority] || priority}</span>;
export const Chip = ({ tone = 'neutral', children, sm, onClick, title }: { tone?: string; children: React.ReactNode; sm?: boolean; onClick?: () => void; title?: string }) => (
  <span className={cx('chip', tone, sm && 'sm', onClick && 'clickable')} onClick={onClick} title={title} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined}>{children}</span>
);

// ---------- Avatar ----------
const PALETTE = ['#1F4E79', '#2E75B6', '#16A085', '#8E44AD', '#D35400', '#C0392B', '#2C3E50', '#7D3C98', '#00897B', '#E67E22'];
export function Avatar({ name, url, size, title }: { name?: string; url?: string | null; size?: 'sm' | 'lg'; title?: string }) {
  const color = PALETTE[[...(name || '?')].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTE.length];
  return <span className={cx('avatar', size)} style={{ background: url ? undefined : color }} title={title || name} aria-label={name}>{url ? <img src={url} alt="" /> : initials(name)}</span>;
}

// ---------- Tarjetas y KPIs ----------
export function Card({ title, sub, actions, children, className, onClick, style }: { title?: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; className?: string; onClick?: () => void; style?: React.CSSProperties }) {
  return (
    <motion.section layout="position" className={cx('card', onClick && 'clickable', className)} onClick={onClick} style={style as any}
      initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}>
      {(title || actions) && (
        <header className="card-head">
          <div><div className="card-title">{title}</div>{sub && <div className="card-sub">{sub}</div>}</div>
          {actions && <div className="row">{actions}</div>}
        </header>
      )}
      {children}
    </motion.section>
  );
}
type KpiProps = { label: string; value: number | null; format?: (n: number) => string; delta?: number | null; deltaLabel?: string; goodWhen?: 'up' | 'down'; icon?: React.ReactNode; tone?: 'danger' | 'success' | 'warning'; onClick?: () => void; foot?: React.ReactNode; accent?: string; loading?: boolean };
export function KpiCard({ label, value, format = (n) => String(Math.round(n)), delta, deltaLabel, goodWhen = 'up', icon, tone, onClick, foot, accent, loading }: KpiProps) {
  const v = useCountUp(value ?? 0);
  const good = delta === null || delta === undefined ? null : goodWhen === 'up' ? delta >= 0 : delta <= 0;
  return (
    <motion.div className={cx('card kpi', tone && `tone-${tone}`, onClick && 'clickable')} onClick={onClick} style={{ ['--kpi-accent' as any]: accent }}
      role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} onKeyDown={(e) => onClick && (e.key === 'Enter' || e.key === ' ') && onClick()}
      initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }} whileTap={onClick ? { scale: 0.98 } : undefined}>
      {icon && <span className="kpi-icon">{icon}</span>}
      <span className="kpi-label">{label}</span>
      {loading ? <span className="skeleton" style={{ height: 34, width: '60%' }} /> : <span className="kpi-value">{value === null ? '—' : format(v)}</span>}
      {delta !== null && delta !== undefined ? (
        <span className="kpi-delta" style={{ color: good ? 'var(--c-success)' : 'var(--c-danger)' }}>
          {delta > 0 ? <ArrowUpRight size={14} /> : delta < 0 ? <ArrowDownRight size={14} /> : <Minus size={14} />}{deltaLabel}
        </span>
      ) : foot ? <span className="kpi-delta muted">{foot}</span> : <span className="kpi-delta">&nbsp;</span>}
    </motion.div>
  );
}

export const Skeleton = ({ h = 16, w = '100%', r, style }: { h?: number | string; w?: number | string; r?: number; style?: React.CSSProperties }) => <span className="skeleton" style={{ display: 'block', height: h, width: w, borderRadius: r, ...style }} aria-hidden />;
export function SkeletonRows({ rows = 5, h = 44 }: { rows?: number; h?: number }) {
  return <div className="col" aria-busy="true" aria-live="polite">{Array.from({ length: rows }).map((_, i) => <Skeleton key={i} h={h} style={{ opacity: 1 - i * 0.12 }} />)}</div>;
}
export function Empty({ icon, title, children, action }: { icon: React.ReactNode; title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <motion.div className="empty" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3 }}>
      <div className="empty-art">{icon}</div>
      <h3>{title}</h3>
      {children && <p className="small" style={{ maxWidth: 380 }}>{children}</p>}
      {action}
    </motion.div>
  );
}
export function Progress({ value, tone }: { value: number; tone?: 'warn' | 'bad' }) {
  return <div className={cx('progress', tone)} role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></div>;
}
export const Spinner = ({ size = 20 }: { size?: number }) => <span className="spinner" style={{ width: size, height: size }} role="status" aria-label="Cargando" />;
export const Tooltip = ({ label, children }: { label: string; children: React.ReactNode }) => <span className="tooltip-host">{children}<span role="tooltip">{label}</span></span>;
export const IconBtn = ({ label, children, onClick, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) => (
  <button type="button" className={cx('icon-btn', className)} aria-label={label} title={label} onClick={onClick} {...rest}>{children}</button>
);
