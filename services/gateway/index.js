// API Gateway: punto único de entrada. Valida el JWT (RS256 vía JWKS del Auth Service), aplica rate limiting,
// cabeceras de seguridad y enruta a cada microservicio propagando los claims del usuario de forma confiable.
import express from 'express';
import helmet from 'helmet';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { randomUUID } from 'node:crypto';
import { SERVICE_PORTS, env, serviceUrl, INTERNAL_TOKEN } from '../../packages/common/config.js';
import { log, logError } from '../../packages/common/logger.js';

const NAME = 'gateway';

// Tabla de ruteo: prefijo → servicio. Las rutas públicas no exigen JWT.
const ROUTES = [
  ['/api/v1/auth', 'auth'],
  ['/api/v1/me/identities', 'auth'],
  ['/api/v1/admin/identity-providers', 'auth'],
  ['/api/v1/me', 'user'], ['/api/v1/users', 'user'], ['/api/v1/teams', 'user'], ['/api/v1/roles', 'user'],
  ['/api/v1/permissions', 'user'], ['/api/v1/settings', 'user'], ['/api/v1/audit', 'user'], ['/api/v1/directory', 'user'],
  ['/api/v1/activities', 'productivity'], ['/api/v1/occurrences', 'productivity'], ['/api/v1/work-items', 'productivity'],
  ['/api/v1/projects', 'productivity'], ['/api/v1/tags', 'productivity'], ['/api/v1/tasks', 'productivity'], ['/api/v1/my-day', 'productivity'],
  ['/api/v1/time-entries', 'productivity'], ['/api/v1/timesheets', 'productivity'],
  ['/api/v1/accounts', 'finance'], ['/api/v1/transactions', 'finance'], ['/api/v1/expenses', 'finance'], ['/api/v1/incomes', 'finance'],
  ['/api/v1/categories', 'finance'], ['/api/v1/budgets', 'finance'], ['/api/v1/recurring-templates', 'finance'], ['/api/v1/imports', 'finance'],
  ['/api/v1/periods', 'finance'], ['/api/v1/exchange-rates', 'finance'],
  ['/api/v1/receipts', 'document'], ['/api/v1/files', 'document'],
  ['/api/v1/dashboards', 'analytics'], ['/api/v1/exports', 'analytics'], ['/api/v1/search', 'analytics'],
  ['/api/v1/notifications', 'notification'], ['/api/v1/notification-preferences', 'notification'], ['/api/v1/dev/mailbox', 'notification'],
];
const PUBLIC = [
  /^\/api\/v1\/auth\/(login|refresh|logout|mfa\/challenge|password\/(forgot|reset|policy-check)|providers|sso\/|invitations|\.well-known)/,
  /^\/api\/v1\/files\/(upload|download)\//,
  /^\/api\/v1\/settings\/public$/,
];

// ---------- Rate limiting (token bucket en memoria por IP y ruta) ----------
const buckets = new Map();
function rateLimit(key, perMinute) {
  const now = Date.now();
  const b = buckets.get(key) || { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60000) * perMinute);
  b.at = now;
  if (b.tokens < 1) { buckets.set(key, b); return false; }
  b.tokens -= 1;
  buckets.set(key, b);
  return true;
}
setInterval(() => { const lim = Date.now() - 600000; for (const [k, b] of buckets) if (b.at < lim) buckets.delete(k); }, 60000).unref();

let jwks = null;
let jwksAt = 0;
async function getJwks() {
  if (jwks && Date.now() - jwksAt < 300000) return jwks;
  const r = await fetch(`${serviceUrl('auth')}/api/v1/auth/.well-known/jwks.json`, { signal: AbortSignal.timeout(4000) });
  jwks = createLocalJWKSet(await r.json());
  jwksAt = Date.now();
  return jwks;
}

const problem = (res, status, code, title) => res.status(status).type('application/problem+json').send(JSON.stringify({ type: `https://teamhub.local/errors/${code.toLowerCase()}`, title, status, code }));

export async function start() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env('TRUST_PROXY', 'loopback, linklocal, uniquelocal'));
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'same-site' } }));
  const corsOrigin = env('CORS_ORIGIN', '');
  if (corsOrigin) {
    app.use((req, res, next) => {
      if (req.headers.origin === corsOrigin) {
        res.setHeader('Access-Control-Allow-Origin', corsOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-requested-with, idempotency-key, x-correlation-id');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      }
      if (req.method === 'OPTIONS') return res.status(204).end();
      next();
    });
  }
  app.get('/health', (_req, res) => res.json({ status: 'ok', service: NAME }));
  app.get('/api/v1/health', async (_req, res) => {
    const out = {};
    await Promise.all(Object.keys(SERVICE_PORTS).filter((s) => s !== 'gateway').map(async (s) => {
      try { const r = await fetch(`${serviceUrl(s)}/health`, { signal: AbortSignal.timeout(2000) }); out[s] = r.ok ? 'ok' : 'down'; } catch { out[s] = 'down'; }
    }));
    res.json({ status: Object.values(out).every((x) => x === 'ok') ? 'ok' : 'degraded', services: out });
  });

  // Rate limiting + autenticación
  app.use('/api', async (req, res, next) => {
    const ip = req.ip;
    const path = req.originalUrl.split('?')[0];
    if (/^\/api\/v1\/auth\/(login|mfa\/challenge|password\/forgot)$/.test(path) && req.method === 'POST') {
      if (!rateLimit(`login:${ip}`, Number(env('RATE_LIMIT_LOGIN', 5)))) return problem(res, 429, 'GEN-429', 'Demasiadas solicitudes; intenta en unos segundos.');
    } else if (!rateLimit(`all:${ip}`, Number(env('RATE_LIMIT_GENERAL', 600)))) {
      return problem(res, 429, 'GEN-429', 'Demasiadas solicitudes; intenta en unos segundos.');
    }
    delete req.headers['x-user'];
    delete req.headers['x-internal-token'];
    req.headers['x-correlation-id'] = req.headers['x-correlation-id'] || randomUUID();
    const isPublic = PUBLIC.some((r) => r.test(path));
    let token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    // EventSource no permite cabeceras: el stream de notificaciones acepta ?access_token=
    if (!token && path === '/api/v1/notifications/stream') token = String(req.query.access_token || '');
    if (token) {
      try {
        const { payload } = await jwtVerify(token, await getJwks(), { issuer: 'teamhub-auth', audience: 'teamhub-api', algorithms: ['RS256'] });
        req.headers['x-user'] = Buffer.from(JSON.stringify(payload)).toString('base64url');
      } catch (e) {
        jwksAt = 0; // fuerza recarga de llaves por si hubo rotación
        if (!isPublic) return problem(res, 401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.');
      }
    } else if (!isPublic) {
      return problem(res, 401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.');
    }
    req.headers['x-internal-token'] = INTERNAL_TOKEN();
    next();
  });

  // Proxies (orden: prefijos más específicos primero)
  const sorted = [...ROUTES].sort((a, b) => b[0].length - a[0].length);
  const proxies = {};
  for (const svc of new Set(ROUTES.map((r) => r[1]))) {
    proxies[svc] = createProxyMiddleware({
      target: serviceUrl(svc), changeOrigin: false, xfwd: true, proxyTimeout: 60000,
      pathRewrite: (_path, req) => req.originalUrl,
      on: {
        error: (err, _req, res) => {
          logError(NAME, err, { svc });
          if (res.writeHead && !res.headersSent) { res.writeHead(503, { 'content-type': 'application/problem+json' }); res.end(JSON.stringify({ title: `Servicio ${svc} no disponible. Intenta en unos segundos.`, status: 503, code: 'GEN-503' })); }
        },
      },
    });
  }
  app.use((req, res, next) => {
    const path = req.originalUrl.split('?')[0];
    const route = sorted.find(([p]) => path === p || path.startsWith(p + '/') || path.startsWith(p + '?'));
    if (!route) return next();
    return proxies[route[1]](req, res, next);
  });
  app.use('/api', (_req, res) => problem(res, 404, 'GEN-404', 'Ruta no encontrada.'));

  const port = Number(env('PORT', SERVICE_PORTS.gateway));
  app.listen(port, env('HOST', '0.0.0.0'), () => log(NAME, `escuchando en :${port}`));
}

if (import.meta.url === `file://${process.argv[1]}`) start();
