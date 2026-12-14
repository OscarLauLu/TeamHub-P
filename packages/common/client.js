// Cliente HTTP servicio-a-servicio con token interno, timeout, reintentos con backoff y circuit breaker simple.
import { INTERNAL_TOKEN, serviceUrl } from './config.js';
import { ApiError } from './http.js';

const breakers = new Map();

export async function callService(svc, method, path, { body, user, timeoutMs = 5000, retries = 2 } = {}) {
  const br = breakers.get(svc) || { fails: 0, openUntil: 0 };
  breakers.set(svc, br);
  if (br.openUntil > Date.now()) throw new ApiError(503, 'GEN-503', `Servicio ${svc} temporalmente no disponible.`);
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const headers = { 'x-internal-token': INTERNAL_TOKEN(), accept: 'application/json' };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (user) headers['x-user'] = Buffer.from(JSON.stringify(user)).toString('base64url');
      const res = await fetch(serviceUrl(svc) + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      br.fails = 0;
      if (!res.ok) throw new ApiError(res.status, data?.code || 'GEN-502', data?.title || `Error en ${svc}`, { upstream: svc });
      return data;
    } catch (e) {
      lastErr = e;
      if (e instanceof ApiError && e.status < 500) throw e; // errores de negocio: no reintentar
      await new Promise((r) => setTimeout(r, 150 * 2 ** attempt + Math.random() * 100));
    }
  }
  br.fails++;
  if (br.fails >= 5) br.openUntil = Date.now() + 15000;
  throw lastErr instanceof ApiError ? lastErr : new ApiError(503, 'GEN-503', `Servicio ${svc} no disponible.`);
}

/** Lee parámetros de la organización (User & Org Service) con caché de 60 s. */
let settingsCache = { at: 0, value: null };
export async function getSettings() {
  if (settingsCache.value && Date.now() - settingsCache.at < 60000) return settingsCache.value;
  try {
    const s = await callService('user', 'GET', '/internal/settings', { retries: 1, timeoutMs: 3000 });
    settingsCache = { at: Date.now(), value: s };
    return s;
  } catch {
    return settingsCache.value || DEFAULT_SETTINGS;
  }
}
export function invalidateSettings() { settingsCache = { at: 0, value: null }; }

export const DEFAULT_SETTINGS = {
  orgName: 'Mi organización',
  baseCurrency: 'PEN',
  timezone: 'America/Lima',
  locale: 'es-PE',
  teamExpenseReceiptThreshold: 500,
  budgetAlertThresholds: [80, 100],
  maxFileSizeMb: 10,
  idleTimeoutMinutes: 30,
  passwordMaxAgeDays: 180,
  mfaRequiredForAdmins: false,
  reopenWindowDays: 7,
  archiveAfterDays: 90,
  occurrenceWindowDays: 14,
  retentionYearsFinance: 5,
  autoProvisionDefaultRole: 'MEMBER',
};
