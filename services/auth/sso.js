// Adaptadores SSO (Anti-Corruption Layer): traducen cada proveedor de identidad al modelo interno
// { subject, email, emailVerified, name }. Agregar un proveedor es configuración, no código (ADR-10).
//  - OIDC (Authorization Code + PKCE, state, nonce): Microsoft Entra ID, Google, Apple, Okta, Auth0, Keycloak…
//  - OAuth2 GitHub (GitHub no implementa OIDC para inicio de sesión de usuarios).
//  - SAML 2.0 (SP-initiated) con aserciones firmadas: ADFS, Okta SAML, Entra ID SAML…
import { createRemoteJWKSet, jwtVerify, decodeJwt } from 'jose';
import { ApiError } from '../../packages/common/http.js';
import { pkceChallenge } from './crypto.js';

export const PRESETS = {
  MICROSOFT: { protocol: 'OIDC', displayName: 'Microsoft', issuerTemplate: 'https://login.microsoftonline.com/{tenant}/v2.0', scopes: 'openid email profile' },
  GOOGLE: { protocol: 'OIDC', displayName: 'Google', issuer: 'https://accounts.google.com', scopes: 'openid email profile' },
  APPLE: { protocol: 'OIDC', displayName: 'Apple', issuer: 'https://appleid.apple.com', scopes: 'openid email name', responseMode: 'form_post' },
  GITHUB: { protocol: 'OAUTH2', displayName: 'GitHub', authorizationEndpoint: 'https://github.com/login/oauth/authorize', tokenEndpoint: 'https://github.com/login/oauth/access_token', scopes: 'read:user user:email' },
  GENERIC_OIDC: { protocol: 'OIDC', displayName: 'SSO empresarial', scopes: 'openid email profile' },
  GENERIC_SAML: { protocol: 'SAML', displayName: 'SSO empresarial (SAML)' },
};

const discoveryCache = new Map();
const jwksCache = new Map();

export function issuerFor(p) {
  if (p.type === 'MICROSOFT') return (p.issuer || PRESETS.MICROSOFT.issuerTemplate).replace('{tenant}', p.config?.tenant || 'common');
  return p.issuer || PRESETS[p.type]?.issuer;
}

export async function discover(p) {
  const iss = issuerFor(p);
  if (!iss) throw new ApiError(422, 'SSO-010', 'Falta el emisor (issuer) del proveedor.');
  const url = p.metadataUrl || `${iss.replace(/\/$/, '')}/.well-known/openid-configuration`;
  const c = discoveryCache.get(url);
  if (c && Date.now() - c.at < 3600_000) return c.doc;
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  if (!res.ok) throw new ApiError(502, 'SSO-011', `No se pudo leer la configuración OIDC del proveedor (${res.status}).`);
  const doc = await res.json();
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) throw new ApiError(502, 'SSO-012', 'La configuración OIDC del proveedor está incompleta.');
  discoveryCache.set(url, { at: Date.now(), doc });
  return doc;
}

/** Construye la URL de autorización del proveedor. */
export async function buildAuthUrl(p, { state, nonce, codeVerifier, redirectUri, loginHint, samlClient }) {
  if (p.protocol === 'SAML') {
    return samlClient.getAuthorizeUrlAsync(state, undefined, {});
  }
  const scope = p.config?.scopes || PRESETS[p.type]?.scopes || 'openid email profile';
  if (p.protocol === 'OAUTH2') {
    const u = new URL(PRESETS.GITHUB.authorizationEndpoint);
    u.search = new URLSearchParams({ client_id: p.clientId, redirect_uri: redirectUri, scope, state, allow_signup: 'false' }).toString();
    return u.toString();
  }
  const d = await discover(p);
  const u = new URL(d.authorization_endpoint);
  const params = {
    client_id: p.clientId, response_type: 'code', redirect_uri: redirectUri, scope, state, nonce,
    code_challenge: pkceChallenge(codeVerifier), code_challenge_method: 'S256',
  };
  if (PRESETS[p.type]?.responseMode) params.response_mode = PRESETS[p.type].responseMode;
  if (p.type === 'MICROSOFT' || p.type === 'GOOGLE') params.prompt = 'select_account';
  if (loginHint) params.login_hint = loginHint;
  u.search = new URLSearchParams(params).toString();
  return u.toString();
}

/** Procesa la respuesta del proveedor y devuelve la identidad normalizada. */
export async function handleCallback(p, { code, samlResponse, codeVerifier, nonce, redirectUri, clientSecret, samlClient }) {
  if (p.protocol === 'SAML') {
    const { profile } = await samlClient.validatePostResponseAsync({ SAMLResponse: samlResponse });
    if (!profile) throw new ApiError(401, 'SSO-020', 'Respuesta SAML inválida.');
    const email = profile.email || profile.mail || profile['http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'] || (String(profile.nameID).includes('@') ? profile.nameID : null);
    const name = profile.displayName || profile['http://schemas.microsoft.com/identity/claims/displayname'] || [profile.givenName, profile.surname].filter(Boolean).join(' ') || null;
    // En SAML el IdP corporativo es la autoridad del correo: se considera verificado si la aserción vino firmada.
    return { subject: String(profile.nameID), email: email?.toLowerCase() || null, emailVerified: !!email, name };
  }
  if (p.protocol === 'OAUTH2') {
    const tr = await fetch(PRESETS.GITHUB.tokenEndpoint, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: p.clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }), signal: AbortSignal.timeout(8000),
    });
    const tok = await tr.json();
    if (!tok.access_token) throw new ApiError(401, 'SSO-021', 'GitHub rechazó el código de autorización.');
    const h = { authorization: `Bearer ${tok.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'TeamHub' };
    const user = await (await fetch('https://api.github.com/user', { headers: h })).json();
    const emails = await (await fetch('https://api.github.com/user/emails', { headers: h })).json();
    const primary = Array.isArray(emails) ? emails.find((e) => e.primary) || emails[0] : null;
    return { subject: String(user.id), email: primary?.email?.toLowerCase() || null, emailVerified: !!primary?.verified, name: user.name || user.login };
  }
  const d = await discover(p);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: p.clientId, code_verifier: codeVerifier });
  if (clientSecret) body.set('client_secret', clientSecret);
  const tr = await fetch(d.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body, signal: AbortSignal.timeout(8000) });
  const tok = await tr.json().catch(() => ({}));
  if (!tr.ok || !tok.id_token) throw new ApiError(401, 'SSO-022', `El proveedor rechazó el intercambio de código${tok.error_description ? ': ' + tok.error_description : '.'}`);
  if (!jwksCache.has(d.jwks_uri)) jwksCache.set(d.jwks_uri, createRemoteJWKSet(new URL(d.jwks_uri)));
  const unverified = decodeJwt(tok.id_token);
  // Microsoft multi-tenant ("common"/"organizations"): el issuer incluye el tenant del usuario.
  const multiTenant = p.type === 'MICROSOFT' && ['common', 'organizations', 'consumers'].includes(p.config?.tenant || 'common');
  const expectedIssuer = multiTenant ? undefined : d.issuer;
  const { payload } = await jwtVerify(tok.id_token, jwksCache.get(d.jwks_uri), { audience: p.clientId, issuer: expectedIssuer, clockTolerance: 60 });
  if (multiTenant && !/^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]{36}\/v2\.0$/.test(String(payload.iss))) throw new ApiError(401, 'SSO-023', 'Emisor del token no válido.');
  if (payload.nonce !== nonce) throw new ApiError(401, 'SSO-024', 'Nonce inválido (posible repetición).');
  const email = (payload.email || (p.type === 'MICROSOFT' ? payload.preferred_username : null) || '').toLowerCase() || null;
  // Microsoft no emite email_verified para cuentas organizacionales: el tenant es la autoridad del dominio.
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true' || (p.type === 'MICROSOFT' && !!email && !unverified.idp);
  return { subject: String(payload.sub), email, emailVerified, name: payload.name || [payload.given_name, payload.family_name].filter(Boolean).join(' ') || null };
}

export async function createSamlClient(p, cert, callbackUrl) {
  const { SAML } = await import('@node-saml/node-saml');
  return new SAML({
    entryPoint: p.config?.ssoUrl,
    issuer: p.config?.spEntityId || 'teamhub',
    idpCert: cert,
    callbackUrl,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    acceptedClockSkewMs: 60000,
    identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
  });
}

/** "Probar conexión" (UC-11b). */
export async function testProvider(p, secret, cert) {
  if (p.protocol === 'SAML') {
    if (!p.config?.ssoUrl || !/^https?:\/\//.test(p.config.ssoUrl)) throw new ApiError(422, 'SSO-030', 'La URL de SSO (SAML) no es válida.');
    if (!cert || cert.replace(/-----[^-]+-----|\s/g, '').length < 100) throw new ApiError(422, 'SSO-031', 'Falta el certificado X.509 del IdP.');
    return { ok: true, detail: 'Configuración SAML válida (URL y certificado).' };
  }
  if (!p.clientId) throw new ApiError(422, 'SSO-032', 'Falta el Client ID.');
  if (p.protocol === 'OAUTH2') {
    if (!secret) throw new ApiError(422, 'SSO-033', 'Falta el secreto del cliente.');
    return { ok: true, detail: 'Configuración OAuth2 de GitHub completa.' };
  }
  const d = await discover(p);
  return { ok: true, detail: `Proveedor OIDC alcanzable. Emisor: ${d.issuer}`, endpoints: { authorization: d.authorization_endpoint, token: d.token_endpoint } };
}
