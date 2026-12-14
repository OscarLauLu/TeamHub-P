// Utilidades HTTP comunes: app Express, errores RFC 7807, contexto de usuario, permisos y arranque de servicio.
import express from 'express';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { INTERNAL_TOKEN, SERVICE_PORTS, env } from './config.js';
import { log, logError } from './logger.js';
import { createDb, COMMON_SQL } from './db.js';
import { createBus } from './bus.js';
import { startOutboxRelay, enqueue } from './outbox.js';

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
export const badRequest = (code, msg, extra) => new ApiError(422, code, msg, extra);
export const notFound = (what = 'Recurso') => new ApiError(404, 'GEN-404', `${what} no encontrado.`);
export const forbidden = (msg = 'No tienes permisos para esta acción.') => new ApiError(403, 'AUTHZ-001', msg);
export const conflict = (code, msg, extra) => new ApiError(409, code, msg, extra);

const safeEq = (a, b) => {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

export function createApp(service) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use((req, res, next) => {
    req.correlationId = req.headers['x-correlation-id'] || randomUUID();
    res.setHeader('X-Correlation-Id', req.correlationId);
    const start = Date.now();
    res.on('finish', () => {
      if (req.path !== '/health' && env('LOG_REQUESTS', 'true') === 'true') {
        log(service, `${req.method} ${req.originalUrl} → ${res.statusCode} ${Date.now() - start}ms`);
      }
    });
    next();
  });
  // Contexto de usuario: el gateway valida el JWT y propaga los claims firmados con el token interno.
  app.use((req, _res, next) => {
    req.internal = safeEq(req.headers['x-internal-token'], INTERNAL_TOKEN());
    req.user = null;
    if (req.internal && req.headers['x-user']) {
      try { req.user = JSON.parse(Buffer.from(String(req.headers['x-user']), 'base64url').toString('utf8')); } catch { /* ignore */ }
    }
    next();
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok', service }));
  return app;
}

export function finalizeApp(service, app) {
  app.use((req, _res, next) => next(new ApiError(404, 'GEN-404', `Ruta no encontrada: ${req.method} ${req.path}`)));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    let status = err.status || err.statusCode || 500;
    if (err.type === 'entity.too.large') status = 413;
    if (status >= 500) logError(service, err, { path: req.path });
    const body = {
      type: `https://teamhub.local/errors/${(err.code || 'GEN-500').toLowerCase()}`,
      title: status >= 500 ? 'Error interno. Inténtalo nuevamente.' : err.message,
      status,
      code: err.code || (status >= 500 ? 'GEN-500' : 'GEN-400'),
      correlationId: req.correlationId,
      ...(err.extra || {}),
    };
    res.status(status).type('application/problem+json').send(JSON.stringify(body));
  });
}

/** Requiere usuario autenticado (llamada vía gateway). */
export function requireUser(req, _res, next) {
  if (!req.user) return next(new ApiError(401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.'));
  next();
}
/** Requiere llamada interna servicio-a-servicio. */
export function requireInternal(req, _res, next) {
  if (!req.internal) return next(forbidden('Solo para uso interno.'));
  next();
}
export const hasPerm = (user, perm) => !!user && (user.perms?.includes(perm) || user.roles?.includes('ADMIN'));
export const requirePerm = (...perms) => (req, _res, next) => {
  if (!req.user) return next(new ApiError(401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.'));
  if (!perms.some((p) => hasPerm(req.user, p))) return next(forbidden());
  next();
};
export const isAdmin = (u) => !!u?.roles?.includes('ADMIN');
export const leadsTeam = (u, teamId) => isAdmin(u) || !!u?.leadTeams?.includes(teamId);
export const inTeam = (u, teamId) => isAdmin(u) || !!u?.teams?.includes(teamId);

/** Registra auditoría local y publica audit.recorded para la auditoría central (User & Org Service). */
export async function audit(q, service, req, entity, entityId, action, diff = null) {
  const actorId = req?.user?.sub || null;
  const ip = req?.headers?.['x-forwarded-for']?.split(',')[0] || req?.ip || null;
  const ua = req?.headers?.['user-agent']?.slice(0, 300) || null;
  await q.query('INSERT INTO audit_log (entity, entity_id, action, actor_id, ip, user_agent, diff) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    entity, entityId ? String(entityId) : null, action, actorId, ip, ua, diff ? JSON.stringify(diff) : null,
  ]);
  await enqueue(q, service, 'audit.recorded', { service, entity, entityId: entityId ? String(entityId) : null, action, actorId, actorName: req?.user?.name || null, ip, diff, at: new Date().toISOString() });
}

/** Diferencias entre dos objetos (para historial/auditoría). */
export function diffObjects(before, after, keys) {
  const d = {};
  for (const k of keys || Object.keys(after || {})) {
    const a = before?.[k];
    const b = after?.[k];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) d[k] = { from: a ?? null, to: b ?? null };
  }
  return d;
}

/**
 * Arranque estándar de un microservicio: BD + migraciones + bus + relay de outbox + HTTP.
 * @returns {{app, db, bus, ctx}}
 */
export async function bootService({ name, schema, migrations, setup }) {
  const db = await createDb(schema);
  await db.migrate(COMMON_SQL + '\n' + migrations);
  const bus = await createBus(name);
  // En modo desarrollo (un solo proceso) se espera a que todos los servicios se suscriban antes de publicar.
  if (globalThis.__teamhubRelayGate) globalThis.__teamhubRelayGate.then(() => startOutboxRelay(name, db, bus));
  else startOutboxRelay(name, db, bus);
  const app = createApp(name);
  app.use(express.json({ limit: '2mb' }));
  app.use((req, _res, next) => { if (req.body === undefined) req.body = {}; next(); });
  const ctx = { name, db, bus, app };
  await setup(ctx);
  finalizeApp(name, app);
  const port = Number(env('PORT', SERVICE_PORTS[name]));
  const host = env('HOST', '0.0.0.0');
  const server = app.listen(port, host, () => log(name, `escuchando en :${port} (bd=${db.kind}, bus=${bus.kind})`));
  ctx.server = server;
  return ctx;
}

/** Paginación por cursor sencilla (offset codificado). */
export function pageParams(req, def = 50, max = 500) {
  const limit = Math.min(Math.max(parseInt(req.query.limit) || def, 1), max);
  const offset = req.query.cursor ? parseInt(Buffer.from(String(req.query.cursor), 'base64url').toString()) || 0 : 0;
  return { limit, offset, next: (n) => (n === limit ? Buffer.from(String(offset + limit)).toString('base64url') : null) };
}
