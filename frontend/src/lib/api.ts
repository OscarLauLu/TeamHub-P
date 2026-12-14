// Cliente HTTP: token de acceso en memoria (nunca en localStorage), renovación automática única (single-flight)
// con refresh token en cookie HttpOnly, errores RFC 7807 y carga de archivos con progreso.
export class ApiError extends Error {
  status: number;
  code: string;
  field?: string;
  data: any;
  constructor(status: number, data: any) {
    super(data?.title || 'Error inesperado');
    this.status = status;
    this.code = data?.code || 'GEN-500';
    this.field = data?.field;
    this.data = data || {};
  }
}

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(reason: string) => void>();
export const onSessionLost = (fn: (reason: string) => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const setAccessToken = (t: string | null) => { accessToken = t; };
export const getAccessToken = () => accessToken;

let inflight: Promise<any> | null = null;
/** Renovación de sesión "single-flight": solicitudes simultáneas comparten una sola llamada. */
export function refreshSession(): Promise<any> {
  if (!inflight) {
    inflight = fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'x-requested-with': 'teamhub' } })
      .then(async (res) => { if (!res.ok) return null; const data = await res.json(); accessToken = data.accessToken; return data; })
      .catch(() => null)
      .finally(() => setTimeout(() => { inflight = null; }, 0));
  }
  return inflight;
}

async function tryRefresh(): Promise<boolean> {
  if (!refreshing) refreshing = refreshSession().then((d) => !!d).finally(() => setTimeout(() => { refreshing = null; }, 0));
  return refreshing;
}

type Opts = { method?: string; body?: any; query?: Record<string, any>; raw?: boolean; signal?: AbortSignal; headers?: Record<string, string> };

export function qs(query?: Record<string, any>) {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '' && v !== false) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function api<T = any>(path: string, opts: Opts = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { 'x-requested-with': 'teamhub', ...(opts.headers || {}) };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  let body = opts.body;
  if (body !== undefined && !(body instanceof FormData) && !(body instanceof Blob)) { headers['content-type'] = 'application/json'; body = JSON.stringify(body); }
  const res = await fetch(`/api/v1${path}${qs(opts.query)}`, { method: opts.method || (body !== undefined ? 'POST' : 'GET'), headers, body, credentials: 'include', signal: opts.signal });
  if (res.status === 401 && !retried && !path.startsWith('/auth/login') && !path.startsWith('/auth/mfa')) {
    if (await tryRefresh()) return api<T>(path, opts, true);
    listeners.forEach((l) => l('expired'));
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
    return res as any;
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { title: text }; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

export const get = <T = any>(path: string, query?: Record<string, any>) => api<T>(path, { query });
export const post = <T = any>(path: string, body: any = {}) => api<T>(path, { method: 'POST', body });
export const put = <T = any>(path: string, body: any = {}) => api<T>(path, { method: 'PUT', body });
export const patch = <T = any>(path: string, body: any = {}) => api<T>(path, { method: 'PATCH', body });
export const del = <T = any>(path: string) => api<T>(path, { method: 'DELETE' });

/** Descarga un archivo (exportaciones) respetando la autenticación. */
export async function download(path: string, query?: Record<string, any>) {
  const res: Response = await api(path, { query, raw: true });
  const blob = await res.blob();
  const name = /filename="?([^";]+)"?/.exec(res.headers.get('content-disposition') || '')?.[1] || 'descarga';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export async function sha256Hex(file: Blob) {
  const buf = await file.arrayBuffer();
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const MIME_BY_EXT: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp', txt: 'text/plain', csv: 'text/csv', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: 'application/zip' };
export const mimeOf = (f: File) => f.type || MIME_BY_EXT[f.name.split('.').pop()?.toLowerCase() || ''] || 'application/octet-stream';

/** Carga directa al almacenamiento: pide URL firmada, sube con progreso (XHR) y devuelve el id del archivo. */
export async function uploadFile(file: File, opts: { kind?: 'RECEIPT' | 'ATTACHMENT'; scope?: string; teamId?: string; allowDuplicate?: boolean; onProgress?: (p: number) => void } = {}) {
  const sha = await sha256Hex(file);
  const endpoint = opts.kind === 'ATTACHMENT' ? '/files/upload-url' : '/receipts/upload-url';
  const u = await post(endpoint, { fileName: file.name, mime: mimeOf(file), size: file.size, sha256: sha, kind: opts.kind || 'RECEIPT', scope: opts.scope, teamId: opts.teamId, allowDuplicate: opts.allowDuplicate });
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', u.uploadUrl);
    xhr.setRequestHeader('content-type', mimeOf(file));
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, JSON.parse(xhr.responseText || '{}'))));
    xhr.onerror = () => reject(new ApiError(0, { title: 'Sin conexión. Inténtalo nuevamente.' }));
    xhr.send(file);
  });
  return { id: u.fileId as string, sha };
}

export const errMsg = (e: any) => (e instanceof ApiError ? e.message : e?.message || 'Ocurrió un error inesperado.');
