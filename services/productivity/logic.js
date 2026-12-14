// Lógica de dominio de Productividad (sin dependencias de infraestructura): máquina de estados,
// reglas de recurrencia (RFC 5545) y parsers de entrada rápida.
import rrulePkg from 'rrule';
import { badRequest, conflict } from '../../packages/common/http.js';
import { addDays, todayLocal } from '../../packages/common/util.js';
import { TIMEZONE } from '../../packages/common/config.js';

const { rrulestr } = rrulePkg;

export const STATUSES = ['PENDING', 'IN_PROGRESS', 'BLOCKED', 'DONE', 'CANCELLED'];
export const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
export const STATUS_LABEL = { PENDING: 'Pendiente', IN_PROGRESS: 'En curso', BLOCKED: 'Bloqueada', DONE: 'Completada', CANCELLED: 'Cancelada' };

// Máquina de estados (sección 2.5). Se admite completar o bloquear directamente desde PENDING por usabilidad (Kanban).
export const TRANSITIONS = {
  PENDING: { start: 'IN_PROGRESS', complete: 'DONE', block: 'BLOCKED', cancel: 'CANCELLED' },
  IN_PROGRESS: { return: 'PENDING', block: 'BLOCKED', complete: 'DONE', cancel: 'CANCELLED' },
  BLOCKED: { unblock: 'IN_PROGRESS', cancel: 'CANCELLED' },
  DONE: { reopen: 'IN_PROGRESS' },
  CANCELLED: {},
};
/** Deduce el evento a partir de origen/destino (arrastre en Kanban). */
export function eventFor(from, to) {
  const e = Object.entries(TRANSITIONS[from] || {}).find(([, dest]) => dest === to);
  return e ? e[0] : null;
}
export function applyTransition(from, event, { reason } = {}) {
  const to = TRANSITIONS[from]?.[event];
  if (!to) throw conflict('ACT-002', `No se puede pasar de “${STATUS_LABEL[from]}” mediante “${event}”.`, { from, event });
  if ((event === 'block' || event === 'cancel') && !String(reason || '').trim()) throw badRequest('ACT-004', 'Indica el motivo.', { field: 'reason' });
  return to;
}

/** Valida y normaliza una regla RRULE (sin DTSTART). Debe generar al menos una fecha en 366 días (ACT-003). */
export function normalizeRule(rule, startDate, endDate) {
  const r = String(rule || '').replace(/^RRULE:/i, '').trim();
  if (!/FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)/.test(r)) throw badRequest('ACT-005', 'La regla de recurrencia no es válida.');
  if (/DTSTART|[\n;]\s*$/.test(r)) throw badRequest('ACT-005', 'La regla de recurrencia no es válida.');
  const dates = expand(r, startDate, startDate, addDays(startDate, 366), endDate);
  if (!dates.length) throw badRequest('ACT-003', 'La regla de recurrencia no genera fechas.');
  return r;
}
export function expand(rule, dtstart, from, to, endDate) {
  const rr = rrulestr(`DTSTART:${dtstart.replace(/-/g, '')}T120000Z\nRRULE:${rule}`);
  const upto = endDate && endDate < to ? endDate : to;
  if (upto < from) return [];
  return rr.between(new Date(from + 'T00:00:00Z'), new Date(upto + 'T23:59:59Z'), true).map((d) => d.toISOString().slice(0, 10));
}
export function nextDates(rule, dtstart, n = 5, endDate) {
  const from = todayLocal() > dtstart ? todayLocal() : dtstart;
  return expand(rule, dtstart, from, addDays(from, 800), endDate).slice(0, n);
}

/** Duraciones: "1h30", "1h 30m", "90m", "1.5", "1,5", "1:30", "2h" → minutos. */
export function parseDuration(input) {
  if (typeof input === 'number') return Math.round(input);
  const s = String(input || '').trim().toLowerCase().replace(',', '.');
  let m;
  if ((m = /^(\d+(?:\.\d+)?)\s*h(?:\s*(\d+)\s*m?)?$/.exec(s))) return Math.round(parseFloat(m[1]) * 60 + (m[2] ? +m[2] : 0));
  if ((m = /^(\d+)\s*m(in)?$/.exec(s))) return +m[1];
  if ((m = /^(\d+):(\d{1,2})$/.exec(s))) return +m[1] * 60 + +m[2];
  if ((m = /^(\d+(?:\.\d+)?)$/.exec(s))) return Math.round(parseFloat(m[1]) * 60);
  return NaN;
}

/** Convierte fecha+hora local (zona de negocio) a ISO UTC. */
export function localToUtc(date, time = '23:59') {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: TIMEZONE(), hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess);
  const g = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(+g.year, +g.month - 1, +g.day, +g.hour, +g.minute);
  return new Date(guess.getTime() - (asLocal - guess.getTime())).toISOString();
}

const DAYS = { domingo: 0, lunes: 1, martes: 2, miercoles: 3, miércoles: 3, jueves: 4, viernes: 5, sabado: 6, sábado: 6 };
/** Pendiente rápido con atajos: "mañana", "viernes 5pm", "!alta", "#proyecto", "15/12". */
export function parseQuickTask(text, today = todayLocal()) {
  let t = ` ${String(text || '').trim()} `;
  const out = { priority: 'MEDIUM', date: null, time: null, project: null };
  const pr = /\s!(cr[ií]tica|alta|media|baja|high|low)\b/i.exec(t);
  if (pr) {
    const k = pr[1].toLowerCase();
    out.priority = k.startsWith('cr') ? 'CRITICAL' : k === 'alta' || k === 'high' ? 'HIGH' : k === 'baja' || k === 'low' ? 'LOW' : 'MEDIUM';
    t = t.replace(pr[0], ' ');
  }
  const pj = /\s#([\p{L}\p{N}_-]+)/u.exec(t);
  if (pj) { out.project = pj[1]; t = t.replace(pj[0], ' '); }
  const tm = /\s(?:a las\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\s(?:a las\s+)?(\d{1,2}):(\d{2})\b/i.exec(t);
  if (tm) {
    let h, mi;
    if (tm[3]) { h = +tm[1] % 12 + (tm[3].toLowerCase() === 'pm' ? 12 : 0); mi = +(tm[2] || 0); } else { h = +tm[4]; mi = +tm[5]; }
    if (h < 24 && mi < 60) { out.time = `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`; t = t.replace(tm[0], ' '); }
  }
  const lower = t.toLowerCase();
  let m;
  if (/\spasado mañana\s/.test(lower)) { out.date = addDays(today, 2); t = t.replace(/\spasado mañana\s/i, ' '); }
  else if (/\smañana\s/.test(lower)) { out.date = addDays(today, 1); t = t.replace(/\smañana\s/i, ' '); }
  else if (/\shoy\s/.test(lower)) { out.date = today; t = t.replace(/\shoy\s/i, ' '); }
  else if ((m = /\s(?:el\s+)?(domingo|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado)\s/i.exec(t))) {
    const target = DAYS[m[1].toLowerCase()];
    const dow = new Date(today + 'T12:00:00Z').getUTCDay();
    out.date = addDays(today, (target - dow + 7) % 7);
    t = t.replace(m[0], ' ');
  } else if ((m = /\s(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s/.exec(t))) {
    const y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : today.slice(0, 4);
    let d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (!m[3] && d < today) d = `${+y + 1}${d.slice(4)}`;
    if (!isNaN(Date.parse(d))) { out.date = d; t = t.replace(m[0], ' '); }
  }
  if (out.time && !out.date) out.date = today;
  out.title = t.replace(/\s+/g, ' ').trim();
  return out;
}
