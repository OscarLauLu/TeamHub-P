// Bus de eventos de dominio (CloudEvents 1.0).
// - Con AMQP_URL: RabbitMQ (exchange tipo topic "teamhub.events", una cola durable por servicio).
// - Sin AMQP_URL: bus en memoria compartido por todos los servicios del proceso (modo desarrollo).
// Entrega "al menos una vez": los consumidores deben ser idempotentes (ver consume()).
import { EventEmitter } from 'node:events';
import { AsyncResource } from 'node:async_hooks';
import { env } from './config.js';
import { log, logError } from './logger.js';

const EXCHANGE = 'teamhub.events';
let memoryEmitter = globalThis.__teamhubMemoryBus || (globalThis.__teamhubMemoryBus = new EventEmitter());
memoryEmitter.setMaxListeners(200);

/** Convierte un patrón "expense.*" / "#" en RegExp (semántica de topic de RabbitMQ). */
export function patternToRegex(p) {
  const esc = p.split('.').map((part) => (part === '*' ? '[^.]+' : part === '#' ? '.*' : part.replace(/[-/\\^$+?()|[\]{}]/g, '\\$&')));
  return new RegExp('^' + esc.join('\\.') + '$');
}

export async function createBus(serviceName) {
  const sb = env('SERVICEBUS_CONNECTION_STRING', '');
  if (sb) return createServiceBus(serviceName, sb);
  const url = env('AMQP_URL', '');
  if (url) return createAmqpBus(serviceName, url);
  return createMemoryBus(serviceName);
}

// Azure Service Bus (producción en Azure): tópico "teamhub-events" y una suscripción por servicio.
// La suscripción se crea por IaC (infra/azure/main.bicep); el filtrado por patrón se hace en el consumidor.
async function createServiceBus(serviceName, conn) {
  const { ServiceBusClient } = await import('@azure/service-bus');
  const topic = env('SERVICEBUS_TOPIC', 'teamhub-events');
  const client = new ServiceBusClient(conn);
  const sender = client.createSender(topic);
  const handlers = [];
  let receiver = null;
  return {
    kind: 'azure-servicebus',
    async publish(evt) { await sender.sendMessages({ body: evt, messageId: evt.id, subject: evt.type, contentType: 'application/cloudevents+json' }); },
    async subscribe(patterns, handler) {
      for (const p of [].concat(patterns)) handlers.push({ re: patternToRegex(p), handler });
      if (receiver) return;
      receiver = client.createReceiver(topic, serviceName, { receiveMode: 'peekLock' });
      receiver.subscribe({
        processMessage: async (msg) => { const evt = msg.body; for (const h of handlers) if (h.re.test(evt.type)) await h.handler(evt); },
        processError: async (args) => logError(serviceName, args.error, { where: 'servicebus' }),
      }, { maxConcurrentCalls: 1, autoCompleteMessages: true });
    },
    async close() { await receiver?.close(); await sender.close(); await client.close(); },
  };
}

// Contexto asíncrono "raíz": los consumidores no heredan el contexto (p. ej. transacción) del publicador.
const rootScope = new AsyncResource('teamhub-bus');

/** Cola FIFO por servicio: los eventos se procesan en el orden publicado (equivale a un consumidor con prefetch 1). */
function serialQueue(serviceName) {
  let tail = Promise.resolve();
  return (fn, evt) => { tail = tail.then(() => fn()).catch((e) => logError(serviceName, e, { event: evt?.type })); return tail; };
}

function createMemoryBus(serviceName) {
  const subs = [];
  const enqueue = serialQueue(serviceName);
  const listener = (evt) => {
    for (const s of subs) {
      if (s.re.test(evt.type)) {
        rootScope.runInAsyncScope(() => enqueue(() => s.handler(evt), evt));
      }
    }
  };
  memoryEmitter.on('event', listener);
  return {
    kind: 'memory',
    async publish(evt) { memoryEmitter.emit('event', evt); },
    async subscribe(patterns, handler) {
      for (const p of [].concat(patterns)) subs.push({ re: patternToRegex(p), handler });
    },
    async close() { memoryEmitter.off('event', listener); },
  };
}

async function createAmqpBus(serviceName, url) {
  const amqp = (await import('amqplib')).default;
  let conn;
  for (let i = 0; i < 30; i++) {
    try { conn = await amqp.connect(url); break; } catch (e) {
      log(serviceName, `RabbitMQ no disponible, reintento ${i + 1}/30…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!conn) throw new Error('No se pudo conectar a RabbitMQ');
  const ch = await conn.createConfirmChannel();
  await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
  const queue = `${serviceName}.events`;
  await ch.assertQueue(queue, { durable: true, deadLetterExchange: '', deadLetterRoutingKey: `${queue}.dlq` });
  await ch.assertQueue(`${queue}.dlq`, { durable: true });
  const handlers = [];
  let consuming = false;
  return {
    kind: 'amqp',
    async publish(evt) {
      await new Promise((resolve, reject) =>
        ch.publish(EXCHANGE, evt.type, Buffer.from(JSON.stringify(evt)), { persistent: true, contentType: 'application/cloudevents+json', messageId: evt.id }, (err) => (err ? reject(err) : resolve())),
      );
    },
    async subscribe(patterns, handler) {
      for (const p of [].concat(patterns)) {
        await ch.bindQueue(queue, EXCHANGE, p);
        handlers.push({ re: patternToRegex(p), handler });
      }
      if (!consuming) {
        consuming = true;
        await ch.prefetch(1); // orden FIFO por servicio (las proyecciones dependen del orden)
        await ch.consume(queue, async (msg) => {
          if (!msg) return;
          try {
            const evt = JSON.parse(msg.content.toString());
            for (const h of handlers) if (h.re.test(evt.type)) await h.handler(evt);
            ch.ack(msg);
          } catch (e) {
            logError(serviceName, e);
            // Reintento único; luego dead-letter.
            if (msg.fields.redelivered) ch.nack(msg, false, false);
            else ch.nack(msg, false, true);
          }
        });
      }
    },
    async close() { await ch.close(); await conn.close(); },
  };
}
