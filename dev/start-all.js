// Modo desarrollo "todo en uno": levanta los 9 componentes en un solo proceso Node con
// PostgreSQL embebido (PGlite, un esquema por servicio) y bus de eventos en memoria.
// Mismo código que en Docker/Kubernetes; solo cambian los adaptadores de BD y mensajería.
// Uso: npm run dev   (API en http://localhost:8080, web en http://localhost:5173 con `npm run dev:web`)
import fs from 'node:fs';
import path from 'node:path';

// Carga .env si existe
const envFile = path.resolve('.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
  }
}
process.env.LOG_REQUESTS ??= 'false';

let open;
globalThis.__teamhubRelayGate = new Promise((r) => { open = r; });

const order = ['user', 'auth', 'productivity', 'finance', 'document', 'analytics', 'notification'];
const t0 = Date.now();
for (const svc of order) {
  const mod = await import(`../services/${svc}/index.js`);
  await mod.start();
}
open();
await (await import('../services/gateway/index.js')).start();
await (await import('../services/scheduler/index.js')).start();
console.log(`\n\x1b[32m✔ TeamHub listo en ${((Date.now() - t0) / 1000).toFixed(1)} s\x1b[0m`);
console.log(`  API Gateway:   http://localhost:${process.env.PORT_GATEWAY || 8080}/api/v1/health`);
console.log(`  Web (Vite):    npm run dev:web  →  http://localhost:5173`);
console.log(`  Admin inicial: ${process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@teamhub.local'} / ${process.env.BOOTSTRAP_ADMIN_PASSWORD ? '(definida en .env)' : 'TeamHub#Admin2026'}`);
console.log(`  Buzón de correos de desarrollo: http://localhost:8080/api/v1/dev/mailbox\n`);
