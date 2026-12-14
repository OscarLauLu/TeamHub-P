// Configuración centralizada leída de variables de entorno.
export const SERVICE_PORTS = {
  gateway: 8080,
  auth: 4001,
  user: 4002,
  productivity: 4003,
  finance: 4004,
  document: 4005,
  analytics: 4006,
  notification: 4007,
  scheduler: 4008,
};

export const env = (name, def) => {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
};

export const isProd = () => env('NODE_ENV', 'development') === 'production';

export const serviceUrl = (svc) =>
  env(`${svc.toUpperCase()}_SERVICE_URL`, `http://127.0.0.1:${SERVICE_PORTS[svc]}`);

export const INTERNAL_TOKEN = () => env('INTERNAL_TOKEN', 'dev-internal-token-change-me');
export const PUBLIC_URL = () => env('PUBLIC_URL', 'http://localhost:5173');
export const TIMEZONE = () => env('APP_TIMEZONE', 'America/Lima');
