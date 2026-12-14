// Prueba E2E del SSO OIDC contra un proveedor de identidad simulado (mismo código que Google / Microsoft / Okta).
// Requiere `npm run dev` en ejecución. Uso: node tests/sso-oidc.mjs
import http from 'node:http';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const BASE = process.env.API_URL || 'http://localhost:8080';
const IDP = 'http://127.0.0.1:9999';
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'mock', alg: 'RS256', use: 'sig' };
const codes = new Map();
let userEmail = 'sso.nuevo@teamhub.local';

const idp = http.createServer(async (req, res) => {
  const u = new URL(req.url, IDP);
  if (u.pathname === '/.well-known/openid-configuration') return res.end(JSON.stringify({ issuer: IDP, authorization_endpoint: `${IDP}/authorize`, token_endpoint: `${IDP}/token`, jwks_uri: `${IDP}/jwks` }));
  if (u.pathname === '/jwks') return res.end(JSON.stringify({ keys: [jwk] }));
  if (u.pathname === '/authorize') {
    const code = Math.random().toString(36).slice(2);
    codes.set(code, { nonce: u.searchParams.get('nonce'), clientId: u.searchParams.get('client_id'), challenge: u.searchParams.get('code_challenge') });
    res.writeHead(302, { location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${u.searchParams.get('state')}` }); return res.end();
  }
  if (u.pathname === '/token') {
    let body = ''; for await (const c of req) body += c;
    const p = new URLSearchParams(body); const c = codes.get(p.get('code'));
    if (!c || !p.get('code_verifier')) { res.writeHead(400); return res.end(JSON.stringify({ error: 'invalid_grant' })); }
    const idt = await new SignJWT({ email: userEmail, email_verified: true, name: 'Usuario SSO', nonce: c.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'mock' }).setIssuer(IDP).setAudience(c.clientId).setSubject('sub-' + userEmail).setIssuedAt().setExpirationTime('5m').sign(privateKey);
    return res.end(JSON.stringify({ access_token: 'x', id_token: idt, token_type: 'Bearer' }));
  }
  res.writeHead(404); res.end();
}).listen(9999);

const cookies = (r) => (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]);
const api = async (method, path, { token, body, cookie } = {}) => {
  const h = { 'x-requested-with': 'teamhub', 'content-type': 'application/json' };
  if (token) h.authorization = `Bearer ${token}`; if (cookie) h.cookie = cookie;
  const r = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  return r;
};
let ok = 0, fail = 0;
const step = async (n, f) => { try { await f(); ok++; console.log(`  \x1b[32m✔\x1b[0m ${n}`); } catch (e) { fail++; console.log(`  \x1b[31m✘ ${n}\x1b[0m ${e.message}`); } };
const expect = (c, m) => { if (!c) throw new Error(m); };

console.log('\nSSO OIDC (proveedor simulado)');
const login = await (await api('POST', '/api/v1/auth/login', { body: { email: 'admin@teamhub.local', password: 'TeamHub#Admin2026' } })).json();
const T = login.accessToken;
let prov;
await step('Configurar proveedor OIDC, probar conexión y habilitar (UC-11b)', async () => {
  prov = await (await api('POST', '/api/v1/admin/identity-providers', { token: T, body: { type: 'GENERIC_OIDC', displayName: 'Okta (simulado)', issuer: IDP, clientId: 'teamhub-client', clientSecret: 's3cr3t', allowedDomains: 'teamhub.local', autoProvision: true } })).json();
  const t = await api('POST', `/api/v1/admin/identity-providers/${prov.id}/test`, { token: T }); expect(t.status === 200, `test ${t.status}`);
  const e = await api('PUT', `/api/v1/admin/identity-providers/${prov.id}`, { token: T, body: { enabled: true } }); expect(e.status === 200, `enable ${e.status}`);
  const pub = await (await api('GET', '/api/v1/auth/providers')).json(); expect(pub.items.some((x) => x.id === prov.id), 'no aparece en login');
});
async function ssoLogin() {
  const r1 = await api('GET', `/api/v1/auth/sso/${prov.id}`);
  expect(r1.status === 302, `inicio ${r1.status}`);
  const binding = cookies(r1).find((c) => c.startsWith('th_sso='));
  const auth = r1.headers.get('location'); expect(auth.startsWith(IDP + '/authorize') && auth.includes('code_challenge_method=S256'), 'sin PKCE');
  const r2 = await fetch(auth, { redirect: 'manual' });
  const cb = new URL(r2.headers.get('location'));
  const r3 = await api('GET', `/api/v1/auth/sso/${prov.id}/callback${cb.search}`, { cookie: binding });
  return { r3, rt: cookies(r3).find((c) => c.startsWith('th_rt=')), loc: r3.headers.get('location') || '' };
}
await step('Login SSO con aprovisionamiento automático (UC-02, PKCE + nonce + state)', async () => {
  const { loc, rt } = await ssoLogin();
  expect(loc.includes('status=ok'), loc); expect(rt, 'sin cookie de sesión');
  const r = await (await api('POST', '/api/v1/auth/refresh', { cookie: rt })).json(); expect(r.accessToken, 'refresh falló');
  const me = await (await api('GET', '/api/v1/me', { token: r.accessToken })).json(); expect(me.email === userEmail && me.status === 'ACTIVE', JSON.stringify(me).slice(0, 120));
});
await step('Segundo login usa la identidad vinculada', async () => { const { loc } = await ssoLogin(); expect(loc.includes('status=ok'), loc); });
await step('Dominio no permitido → SSO-007', async () => { userEmail = 'intruso@otro.com'; const { loc } = await ssoLogin(); expect(loc.includes('SSO-007'), loc); });
await step('Estado inválido (CSRF) → rechazado', async () => { const r = await api('GET', `/api/v1/auth/sso/${prov.id}/callback?code=x&state=falso`); expect((r.headers.get('location') || '').includes('status=error'), 'aceptó estado falso'); });
await step('Descubrimiento por dominio ("Otro proveedor")', async () => { const d = await (await api('POST', '/api/v1/auth/sso/discover', { body: { email: 'alguien@teamhub.local' } })).json(); expect(d.providerId === prov.id, JSON.stringify(d)); });
await step('SSO obligatorio bloquea contraseña local (RF-002c)', async () => {
  await api('PUT', `/api/v1/admin/identity-providers/${prov.id}`, { token: T, body: { enforceSso: true, allowedDomains: 'sso-only.pe' } });
  const r = await api('POST', '/api/v1/auth/login', { body: { email: 'x@sso-only.pe', password: 'loquesea12345' } }); const d = await r.json(); expect(d.code === 'AUTH-005', JSON.stringify(d));
  await api('DELETE', `/api/v1/admin/identity-providers/${prov.id}`, { token: T });
});
idp.close();
console.log(`\n${fail ? '\x1b[31m' : '\x1b[32m'}${ok} OK, ${fail} fallidas\x1b[0m\n`);
process.exit(fail ? 1 : 0);
