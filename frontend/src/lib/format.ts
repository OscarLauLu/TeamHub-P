// Formatos regionales es-PE (RNF-16): S/ 1,234.50 · dd/mm/aaaa · semana inicia lunes · America/Lima.
export const TZ = 'America/Lima';
const nf2 = new Intl.NumberFormat('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('es-PE', { maximumFractionDigits: 0 });

export const money = (n: number | null | undefined, ccy = 'PEN') => `${ccy === 'USD' ? 'US$' : 'S/'} ${nf2.format(Number(n || 0))}`;
export const moneyShort = (n: number, ccy = 'PEN') => {
  const a = Math.abs(n);
  const s = a >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : a >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : nf0.format(n);
  return `${ccy === 'USD' ? 'US$' : 'S/'} ${s}`;
};
export const num = (n: number) => nf0.format(n || 0);
export const pct = (n: number | null | undefined, d = 0) => (n === null || n === undefined ? '—' : `${n.toFixed(d)} %`);

export function todayISO() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function toLocalISO(d: Date | string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(typeof d === 'string' ? new Date(d) : d);
}
export function addDays(iso: string, n: number) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function dmy(iso?: string | null) { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return `${d}/${m}/${y}`; }
export function dm(iso?: string | null) { if (!iso) return '—'; const [, m, d] = iso.slice(0, 10).split('-'); return `${d}/${m}`; }
export const dateTime = (ts?: string | null) => (ts ? new Date(ts).toLocaleString('es-PE', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }) : '—');
export const monthName = (ym: string) => { const [y, m] = ym.split('-').map(Number); const s = new Date(Date.UTC(y, m - 1, 15)).toLocaleString('es-PE', { month: 'long', year: 'numeric', timeZone: 'UTC' }); return s.charAt(0).toUpperCase() + s.slice(1); };
export const monthShort = (ym: string) => new Date(ym + '-15T12:00:00Z').toLocaleString('es-PE', { month: 'short', timeZone: 'UTC' }).replace('.', '');
export function shiftMonth(ym: string, n: number) { const [y, m] = ym.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); }

export function relDay(iso?: string | null) {
  if (!iso) return 'Sin fecha';
  const t = todayISO();
  const diff = Math.round((Date.parse(iso.slice(0, 10)) - Date.parse(t)) / 86400000);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Mañana';
  if (diff === -1) return 'Ayer';
  if (diff > 1 && diff < 7) return new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleString('es-PE', { weekday: 'long', timeZone: 'UTC' });
  if (diff < 0 && diff > -7) return `Hace ${-diff} días`;
  return dmy(iso);
}
export function timeAgo(ts: string) {
  const s = (Date.now() - new Date(ts).getTime()) / 1000;
  if (s < 60) return 'justo ahora';
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  if (s < 604800) return `hace ${Math.floor(s / 86400)} d`;
  return dmy(toLocalISO(ts));
}
export const minutesToHuman = (m: number) => { if (!m) return '0 m'; const h = Math.floor(m / 60); const r = m % 60; return h ? `${h} h${r ? ` ${r} m` : ''}` : `${r} m`; };
export function parseDuration(s: string) {
  const t = String(s || '').trim().toLowerCase().replace(',', '.');
  let m;
  if ((m = /^(\d+(?:\.\d+)?)\s*h(?:\s*(\d+)\s*m?)?$/.exec(t))) return Math.round(parseFloat(m[1]) * 60 + (m[2] ? +m[2] : 0));
  if ((m = /^(\d+)\s*m(in)?$/.exec(t))) return +m[1];
  if ((m = /^(\d+):(\d{1,2})$/.exec(t))) return +m[1] * 60 + +m[2];
  if ((m = /^(\d+(?:\.\d+)?)$/.exec(t))) return Math.round(parseFloat(m[1]) * 60);
  return NaN;
}
/** Monto escrito por el usuario: acepta "1234,5", "1,234.50", "S/ 45" */
export function parseAmount(s: string) {
  let t = String(s || '').replace(/[^\d,.-]/g, '');
  if (/,\d{1,2}$/.test(t) && t.includes('.')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/,\d{1,2}$/.test(t)) t = t.replace(',', '.');
  else t = t.replace(/,/g, '');
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : NaN;
}
export function isoWeek(iso: string) {
  const d = new Date(iso + 'T12:00:00Z'); const day = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const w = 1 + Math.round(((d.getTime() - firstThu.getTime()) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(w).padStart(2, '0')}`;
}
export function weekStart(isoW: string) {
  const [y, w] = isoW.split('-W').map(Number); const jan4 = new Date(Date.UTC(y, 0, 4));
  const mon = new Date(jan4); mon.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7); return mon.toISOString().slice(0, 10);
}
export const initials = (name?: string) => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();
export const STATUS_LABEL: Record<string, string> = { PENDING: 'Pendiente', IN_PROGRESS: 'En curso', BLOCKED: 'Bloqueada', DONE: 'Completada', CANCELLED: 'Cancelada', TODO: 'Pendiente' };
export const PRIORITY_LABEL: Record<string, string> = { CRITICAL: 'Crítica', HIGH: 'Alta', MEDIUM: 'Media', LOW: 'Baja' };
export const PAYMENT_LABEL: Record<string, string> = { CASH: 'Efectivo', DEBIT_CARD: 'Débito', CREDIT_CARD: 'Crédito', TRANSFER: 'Transferencia', WALLET: 'Yape / Plin' };
export const TX_STATUS: Record<string, { label: string; tone: string }> = { CONFIRMED: { label: 'Confirmado', tone: 'ok' }, PENDING_SUPPORT: { label: 'Falta sustento', tone: 'warn' }, PENDING_REVIEW: { label: 'Por revisar', tone: 'info' }, VOIDED: { label: 'Anulado', tone: 'neutral' }, DRAFT: { label: 'Borrador', tone: 'neutral' } };
