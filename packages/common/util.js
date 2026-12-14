// Utilidades varias: fechas en zona horaria de negocio, cifrado de secretos, firmas HMAC, validación.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { env, TIMEZONE } from './config.js';
import { badRequest } from './http.js';

/** Fecha de negocio (YYYY-MM-DD) en America/Lima. */
export function todayLocal(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
export function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function isoWeek(isoDate) {
  const d = new Date(isoDate + 'T12:00:00Z');
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d - firstThu) / 86400000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
export function weekRange(isoWeekStr) {
  const [y, w] = isoWeekStr.split('-W').map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7) + (w - 1) * 7);
  const from = monday.toISOString().slice(0, 10);
  return { from, to: addDays(from, 6) };
}
export const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// --- Cifrado de secretos en reposo (AES-256-GCM). En Azure se reemplaza por referencias a Key Vault ("kv:<nombre>").
const key = () => createHash('sha256').update(env('APP_ENCRYPTION_KEY', 'dev-encryption-key-change-me')).digest();
export function encrypt(plain) {
  if (plain == null || plain === '') return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return 'enc:' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
export function decrypt(blob) {
  if (!blob) return null;
  if (blob.startsWith('kv:')) return env(blob.slice(3).replace(/[^A-Z0-9_]/gi, '_').toUpperCase(), null);
  if (!blob.startsWith('enc:')) return blob;
  const raw = Buffer.from(blob.slice(4), 'base64');
  const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
}

// --- Tokens firmados (URLs temporales tipo SAS).
const signKey = () => env('URL_SIGNING_KEY', 'dev-url-signing-key-change-me');
export function signToken(payload, ttlSeconds) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds })).toString('base64url');
  const sig = createHmac('sha256', signKey()).update(body).digest('base64url');
  return `${body}.${sig}`;
}
export function verifyToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const exp = createHmac('sha256', signKey()).update(body).digest('base64url');
  if (exp.length !== sig.length || !timingSafeEqual(Buffer.from(exp), Buffer.from(sig))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (p.exp < Math.floor(Date.now() / 1000)) return null;
  return p;
}

// --- Validación mínima de entrada.
export const v = {
  str(val, field, { required = false, max = 500, min = 0 } = {}) {
    if (val === undefined || val === null || val === '') {
      if (required) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
      return null;
    }
    const s = String(val).trim();
    if (required && !s) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
    if (s.length > max) throw badRequest('VAL-002', `"${field}" supera ${max} caracteres.`, { field });
    if (s.length < min) throw badRequest('VAL-003', `"${field}" debe tener al menos ${min} caracteres.`, { field });
    return s;
  },
  enum(val, field, options, { required = false, def = null } = {}) {
    if (val === undefined || val === null || val === '') {
      if (required) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
      return def;
    }
    if (!options.includes(val)) throw badRequest('VAL-004', `Valor inválido para "${field}".`, { field });
    return val;
  },
  date(val, field, { required = false } = {}) {
    if (!val) {
      if (required) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
      return null;
    }
    const s = String(val).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(Date.parse(s))) throw badRequest('VAL-005', `Fecha inválida en "${field}".`, { field });
    return s;
  },
  num(val, field, { required = false, min = -Infinity, max = Infinity } = {}) {
    if (val === undefined || val === null || val === '') {
      if (required) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
      return null;
    }
    const n = Number(String(val).replace(',', '.'));
    if (!Number.isFinite(n) || n < min || n > max) throw badRequest('VAL-006', `Número inválido en "${field}".`, { field });
    return n;
  },
  uuid(val, field, { required = false } = {}) {
    if (!val) {
      if (required) throw badRequest('VAL-001', `El campo "${field}" es obligatorio.`, { field });
      return null;
    }
    if (!/^[0-9a-f-]{36}$/i.test(String(val))) throw badRequest('VAL-007', `Identificador inválido en "${field}".`, { field });
    return String(val);
  },
  email(val, field = 'email', opts = {}) {
    const s = v.str(val, field, { ...opts, max: 150 });
    if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw badRequest('VAL-008', 'Correo inválido.', { field });
    return s ? s.toLowerCase() : s;
  },
};
