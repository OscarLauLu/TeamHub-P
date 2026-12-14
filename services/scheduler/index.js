// Scheduler: ejecuta los procesos programados invocando endpoints internos idempotentes de cada servicio.
// Debe correr con 1 réplica (los jobs son idempotentes, por lo que una ejecución duplicada no genera datos repetidos).
import express from 'express';
import { callService } from '../../packages/common/client.js';
import { env, SERVICE_PORTS, TIMEZONE } from '../../packages/common/config.js';
import { log, logError } from '../../packages/common/logger.js';

const NAME = 'scheduler';
// cron simplificado: every = minutos; at = 'HH:MM' en America/Lima (diario)
export const JOBS = [
  { name: 'Recordatorios y pendientes por vencer', svc: 'productivity', path: '/internal/jobs/reminders', every: 1 },
  { name: 'Generar ocurrencias recurrentes (14 días)', svc: 'productivity', path: '/internal/jobs/generate-occurrences', at: '00:30', onStart: true },
  { name: 'Materializar ingresos/gastos recurrentes', svc: 'finance', path: '/internal/jobs/recurring', every: 60, onStart: true },
  { name: 'Avisos de actividades vencidas', svc: 'productivity', path: '/internal/jobs/overdue', at: '08:00' },
  { name: 'Resumen diario por correo', svc: 'notification', path: '/internal/jobs/digest', every: 15 },
  { name: 'Archivar actividades cerradas (> 90 días)', svc: 'productivity', path: '/internal/jobs/archive', at: '02:00' },
];

const lastRun = new Map();
const history = [];

function nowLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}` };
}

async function run(job) {
  const start = Date.now();
  try {
    const out = await callService(job.svc, 'POST', job.path, { timeoutMs: 120000, retries: 1 });
    history.unshift({ job: job.name, at: new Date().toISOString(), ok: true, ms: Date.now() - start, out });
    if (out && Object.values(out).some((x) => typeof x === 'number' && x > 0)) log(NAME, `${job.name}: ${JSON.stringify(out)}`);
  } catch (e) {
    history.unshift({ job: job.name, at: new Date().toISOString(), ok: false, error: e.message });
    logError(NAME, e, { job: job.name });
  }
  history.length = Math.min(history.length, 200);
}

export async function start() {
  const app = express();
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: NAME }));
  app.get('/jobs', (_req, res) => res.json({ jobs: JOBS, history: history.slice(0, 50) }));
  app.listen(Number(env('PORT', SERVICE_PORTS.scheduler)), env('HOST', '0.0.0.0'), () => log(NAME, `programador activo (${JOBS.length} jobs, zona ${TIMEZONE()})`));

  const delay = Number(env('SCHEDULER_START_DELAY_MS', 8000));
  setTimeout(async () => { for (const j of JOBS.filter((x) => x.onStart)) await run(j); }, delay);
  setInterval(async () => {
    const { date, hm } = nowLocal();
    for (const j of JOBS) {
      const key = j.name;
      if (j.every) {
        const last = lastRun.get(key) || 0;
        if (Date.now() - last >= j.every * 60000 - 1000) { lastRun.set(key, Date.now()); run(j); }
      } else if (j.at && hm >= j.at && lastRun.get(key) !== date) {
        lastRun.set(key, date); run(j);
      }
    }
  }, 30000).unref?.();
}

if (import.meta.url === `file://${process.argv[1]}`) start();
