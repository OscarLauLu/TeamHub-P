// Primitivas criptográficas del Auth Service: Argon2id (nativo Node 24), TOTP (RFC 6238), llaves RS256.
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const argon2 = promisify(crypto.argon2);
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 };
const b64 = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '');

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = await argon2('argon2id', { message: Buffer.from(password, 'utf8'), nonce: salt, ...PARAMS });
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password, encoded) {
  if (!encoded || !password) return false;
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(encoded);
  if (!m) return false;
  const [, mem, t, p, salt, hash] = m;
  const expected = Buffer.from(hash, 'base64');
  const got = await argon2('argon2id', { message: Buffer.from(password, 'utf8'), nonce: Buffer.from(salt, 'base64'), memory: +mem, passes: +t, parallelism: +p, tagLength: expected.length });
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

// ---------- Política de contraseñas (RF-006) ----------
const COMMON = new Set(['123456789012', 'password1234', 'contraseña123', 'qwertyuiop12', 'administrador', 'passwordpassword', '1234567890ab', 'iloveyou1234', 'welcome12345', 'teamhub12345', 'peru12345678', 'lima12345678', 'abcdefghijkl', 'aaaaaaaaaaaa', 'qwerty123456', 'password12345', 'admin1234567', 'changeme1234', 'letmein12345', 'football1234']);
export async function checkPasswordPolicy(password, email = '') {
  const errors = [];
  if (!password || password.length < 12) errors.push('Debe tener al menos 12 caracteres.');
  if (password && password.length > 128) errors.push('No debe superar 128 caracteres.');
  const lower = (password || '').toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password || '')) errors.push('Es una contraseña demasiado común.');
  const local = email.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && lower.includes(local)) errors.push('No debe contener tu usuario de correo.');
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(password || '')).length;
  if (classes < 3) errors.push('Combina al menos 3 de: minúsculas, mayúsculas, números y símbolos.');
  if (!errors.length && process.env.HIBP_CHECK === 'true') {
    // k-anonimato: solo se envían los 5 primeros caracteres del SHA-1.
    try {
      const sha = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
      const r = await fetch(`https://api.pwnedpasswords.com/range/${sha.slice(0, 5)}`, { signal: AbortSignal.timeout(3000) });
      if (r.ok && (await r.text()).includes(sha.slice(5))) errors.push('Esta contraseña apareció en filtraciones conocidas.');
    } catch { /* fail-open */ }
  }
  return errors;
}

// ---------- TOTP ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(str) {
  const clean = str.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch); if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0');
}
export const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
export const totpNow = (secret, t = Date.now()) => hotp(secret, Math.floor(t / 30000));
export function verifyTotp(secret, code, window = 1) {
  if (!/^\d{6}$/.test(String(code || ''))) return false;
  const c = Math.floor(Date.now() / 30000);
  for (let i = -window; i <= window; i++) if (hotp(secret, c + i) === String(code)) return true;
  return false;
}

export const randomToken = (n = 32) => crypto.randomBytes(n).toString('base64url');
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const pkceChallenge = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
