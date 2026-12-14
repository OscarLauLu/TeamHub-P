// Patrón Transactional Outbox: los eventos se guardan en la misma transacción que el cambio de negocio
// y un "relay" los publica en el bus. Garantiza que no se pierden eventos (ADR-02).
import { randomUUID } from 'node:crypto';
import { logError } from './logger.js';

/** Inserta un evento en la outbox usando la conexión/transacción recibida. */
export async function enqueue(q, source, type, data, subject = null) {
  const evt = {
    specversion: '1.0',
    id: randomUUID(),
    source: `teamhub/${source}`,
    type,
    subject,
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data,
  };
  await q.query('INSERT INTO outbox (id, type, subject, payload) VALUES ($1,$2,$3,$4)', [evt.id, type, subject, JSON.stringify(evt)]);
  return evt;
}

export function startOutboxRelay(service, db, bus, intervalMs = 300) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await db.tx(async (q) => {
        const { rows } = await q.query(
          'SELECT id, payload FROM outbox WHERE published_at IS NULL ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED',
        );
        for (const r of rows) {
          const evt = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
          await bus.publish(evt);
          await q.query('UPDATE outbox SET published_at = now() WHERE id = $1', [r.id]);
        }
      });
    } catch (e) {
      logError(service, e, { where: 'outbox-relay' });
    } finally {
      running = false;
    }
  };
  const t = setInterval(tick, intervalMs);
  t.unref?.();
  return () => clearInterval(t);
}

/** Consumo idempotente (inbox): procesa cada evento una sola vez por servicio. */
export function idempotent(db, handler) {
  return async (evt) => {
    const { rows } = await db.query(
      'INSERT INTO processed_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING event_id',
      [evt.id],
    );
    if (!rows.length) return; // ya procesado
    try {
      await handler(evt);
    } catch (e) {
      await db.query('DELETE FROM processed_events WHERE event_id = $1', [evt.id]);
      throw e;
    }
  };
}
