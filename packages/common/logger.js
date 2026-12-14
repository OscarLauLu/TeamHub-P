// Logs estructurados JSON (en desarrollo, formato legible).
const pretty = process.env.LOG_FORMAT !== 'json';
const COLORS = { auth: 35, user: 36, productivity: 32, finance: 33, document: 34, analytics: 95, notification: 96, gateway: 37, scheduler: 90 };

export function log(service, msg, extra = {}) {
  if (pretty) {
    const c = COLORS[service] || 37;
    const ex = Object.keys(extra).length ? ' ' + JSON.stringify(extra) : '';
    console.log(`\x1b[${c}m[${service}]\x1b[0m ${msg}${ex}`);
  } else {
    console.log(JSON.stringify({ ts: new Date().toISOString(), service, msg, ...extra }));
  }
}

export function logError(service, err, extra = {}) {
  if (pretty) console.error(`\x1b[31m[${service}] ERROR\x1b[0m ${err?.stack || err}`, Object.keys(extra).length ? extra : '');
  else console.error(JSON.stringify({ ts: new Date().toISOString(), service, level: 'error', msg: String(err?.message || err), stack: err?.stack, ...extra }));
}
