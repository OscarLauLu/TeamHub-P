// Acceso a datos con "base de datos por servicio".
// - Producción / Docker: PostgreSQL (pg) — cada servicio usa su propia BD (DATABASE_URL del servicio).
// - Desarrollo sin Docker: PGlite (PostgreSQL en WASM, embebido) con un esquema por servicio.
// En ambos casos todas las consultas se ejecutan con search_path = <esquema del servicio>.
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from './config.js';
import { log } from './logger.js';

// Modo desarrollo: una sola instancia PGlite (un "servidor" PostgreSQL embebido) con un esquema por servicio.
// Regla de diseño: nunca se hacen llamadas HTTP a otros servicios dentro de una transacción (evita bloqueos y
// transacciones largas; en producción cada servicio tiene su propia base de datos).
let shared = null;
async function getPglite() {
  if (!shared) {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = env('PGLITE_DIR', path.resolve('.data/pglite'));
    fs.mkdirSync(dir, { recursive: true });
    shared = new PGlite(dir);
    await shared.waitReady;
    log('db', `PostgreSQL embebido (PGlite) en ${dir}`);
  }
  return shared;
}

/**
 * Crea el cliente de BD para un servicio.
 * @param {string} schema esquema/BD lógica del servicio (auth, org, prod, fin, doc, ana, notif)
 */
export async function createDb(schema) {
  const url = env(`${schema.toUpperCase()}_DATABASE_URL`, env('DATABASE_URL', ''));
  if (url) return createPgDb(schema, url);
  return createPgliteDb(schema);
}

async function createPgDb(schema, url) {
  const pg = (await import('pg')).default;
  // NUMERIC como string -> lo convertimos a número de JS (montos con 2 decimales son seguros en double para presentación;
  // los cálculos monetarios críticos se hacen en SQL con NUMERIC).
  pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
  pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));
  pg.types.setTypeParser(1082, (v) => v); // DATE como 'YYYY-MM-DD'
  const pool = new pg.Pool({ connectionString: url, max: Number(env('DB_POOL_MAX', 10)) });
  pool.on('connect', (c) => c.query(`CREATE SCHEMA IF NOT EXISTS ${schema}; SET search_path TO ${schema}, public`));
  const db = {
    kind: 'pg',
    schema,
    async query(sql, params = []) {
      const r = await pool.query(sql, params);
      return r;
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await fn({ query: (s, p = []) => client.query(s, p) });
        await client.query('COMMIT');
        return res;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    async migrate(sqlText) {
      await pool.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      const client = await pool.connect();
      try {
        await client.query(`SET search_path TO ${schema}, public`);
        await client.query(sqlText);
      } finally {
        client.release();
      }
    },
    async close() { await pool.end(); },
  };
  return db;
}

function normalizeRows(rows) {
  // PGlite devuelve NUMERIC como string y DATE como Date: lo homologamos con pg.
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      const v = r[k];
      if (v instanceof Date && r[k] !== null && k.endsWith('_date')) r[k] = v.toISOString().slice(0, 10);
    }
  }
  return rows;
}

async function createPgliteDb(schema) {
  const pgl = await getPglite();
  const { types } = await import('@electric-sql/pglite');
  const parsers = {
    [types.NUMERIC]: (v) => (v === null ? null : Number(v)),
    [types.INT8]: (v) => (v === null ? null : Number(v)),
    [types.DATE]: (v) => v,
  };
  const run = async (q, sql, params) => {
    const r = await q.query(sql, params, { parsers });
    return { rows: normalizeRows(r.rows), rowCount: r.affectedRows ?? r.rows.length };
  };
  // PGlite usa una sola conexión: si se consulta desde dentro de una transacción se reutiliza (evita bloqueos).
  const als = new AsyncLocalStorage();
  const db = {
    kind: 'pglite',
    schema,
    async query(sql, params = []) {
      const cur = als.getStore();
      if (cur) return run(cur, sql, params);
      return pgl.transaction(async (t) => {
        await t.query(`SET LOCAL search_path TO ${schema}, public`);
        return run(t, sql, params);
      });
    },
    async tx(fn) {
      const cur = als.getStore();
      if (cur) return fn({ query: (s, p = []) => run(cur, s, p) });
      return pgl.transaction(async (t) => {
        await t.query(`SET LOCAL search_path TO ${schema}, public`);
        return als.run(t, () => fn({ query: (s, p = []) => run(t, s, p) }));
      });
    },
    async migrate(sqlText) {
      await pgl.exec(`CREATE SCHEMA IF NOT EXISTS ${schema}; SET search_path TO ${schema}, public;\n${sqlText}\nSET search_path TO public;`);
    },
    async close() {},
  };
  return db;
}

/** Tablas técnicas comunes a todos los servicios (outbox, inbox idempotente, auditoría local). */
export const COMMON_SQL = `
CREATE TABLE IF NOT EXISTS outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type varchar(80) NOT NULL,
  subject varchar(120),
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_outbox_pending ON outbox (created_at) WHERE published_at IS NULL;
CREATE TABLE IF NOT EXISTS processed_events (
  event_id uuid PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  entity varchar(40) NOT NULL,
  entity_id varchar(60),
  action varchar(20) NOT NULL,
  actor_id uuid,
  ip varchar(60),
  user_agent varchar(300),
  diff jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
`;
