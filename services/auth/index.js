// Auth Service: login con credenciales, SSO multi-proveedor, MFA TOTP, tokens JWT RS256 + refresh rotativo,
// recuperación de contraseña, invitaciones, sesiones y configuración de proveedores de identidad.
import cookieParser from 'cookie-parser';
import express from 'express';
import { SignJWT, exportJWK, generateKeyPair, importJWK, jwtVerify } from 'jose';
import QRCode from 'qrcode';
import { bootService, requireUser, requirePerm, requireInternal, audit, ApiError, badRequest, notFound, forbidden, conflict } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { callService, getSettings, invalidateSettings } from '../../packages/common/client.js';
import { env, isProd, PUBLIC_URL } from '../../packages/common/config.js';
import { encrypt, decrypt, v } from '../../packages/common/util.js';
import { hashPassword, verifyPassword, checkPasswordPolicy, newTotpSecret, verifyTotp, randomToken, sha256 } from './crypto.js';
import { PRESETS, buildAuthUrl, handleCallback, createSamlClient, testProvider } from './sso.js';

const SVC = 'auth';
const ISS = 'teamhub-auth';
const AUD = 'teamhub-api';
const ACCESS_TTL = 15 * 60;
const REFRESH_DAYS = 7;
const COOKIE = 'th_rt';

const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS credentials (
  user_id uuid PRIMARY KEY,
  email varchar(150) NOT NULL,
  password_hash varchar(255),
  failed_attempts smallint NOT NULL DEFAULT 0,
  locked_until timestamptz,
  mfa_secret text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  pending_mfa_secret text,
  password_changed_at timestamptz,
  status varchar(10) NOT NULL DEFAULT 'ACTIVE',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cred_email ON credentials (lower(email));
CREATE TABLE IF NOT EXISTS refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  device varchar(200),
  ip varchar(60),
  remember boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by uuid
);
CREATE INDEX IF NOT EXISTS ix_rt_user ON refresh_tokens (user_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS one_time_tokens (
  token_hash char(64) PRIMARY KEY,
  user_id uuid NOT NULL,
  kind varchar(10) NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS signing_keys (
  kid varchar(40) PRIMARY KEY,
  private_jwk text NOT NULL,
  public_jwk jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS identity_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type varchar(14) NOT NULL,
  protocol varchar(6) NOT NULL,
  display_name varchar(60) NOT NULL,
  issuer varchar(400),
  metadata_url varchar(400),
  client_id varchar(200),
  secret_ref text,
  idp_cert text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  allowed_domains text[] NOT NULL DEFAULT '{}',
  auto_provision boolean NOT NULL DEFAULT false,
  enforce_sso boolean NOT NULL DEFAULT false,
  default_role varchar(20) NOT NULL DEFAULT 'MEMBER',
  enabled boolean NOT NULL DEFAULT false,
  sort_order int NOT NULL DEFAULT 0,
  last_test_at timestamptz,
  last_test_ok boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz
);
CREATE TABLE IF NOT EXISTS external_identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  provider_id uuid NOT NULL REFERENCES identity_providers(id) ON DELETE CASCADE,
  subject varchar(255) NOT NULL,
  email_at_idp varchar(150),
  email_verified boolean NOT NULL DEFAULT false,
  linked_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  UNIQUE (provider_id, subject)
);
CREATE TABLE IF NOT EXISTS sso_states (
  state varchar(64) PRIMARY KEY,
  provider_id uuid NOT NULL,
  code_verifier varchar(128),
  nonce varchar(64),
  mode varchar(6) NOT NULL DEFAULT 'login',
  user_id uuid,
  browser_binding char(64),
  created_at timestamptz NOT NULL DEFAULT now()
);
`;

const cookieOpts = (remember) => ({
  httpOnly: true, secure: isProd() || env('COOKIE_SECURE', 'false') === 'true', sameSite: 'strict', path: '/api/v1/auth',
  ...(remember ? { maxAge: REFRESH_DAYS * 86400 * 1000 } : {}),
});
const genericFail = () => new ApiError(401, 'AUTH-001', 'Correo o contraseña incorrectos.');

export async function start() {
  return bootService({
    name: SVC, schema: 'auth', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      app.use(cookieParser());
      app.use('/api/v1/auth/sso', express.urlencoded({ extended: false, limit: '1mb' }));

      // ---------- Llaves de firma (RS256) ----------
      let signing = await loadOrCreateKey(db);
      const jwks = async () => {
        const { rows } = await db.query('SELECT public_jwk FROM signing_keys ORDER BY created_at DESC LIMIT 3');
        return { keys: rows.map((r) => r.public_jwk) };
      };
      app.get('/api/v1/auth/.well-known/jwks.json', async (_req, res) => res.set('cache-control', 'public, max-age=300').json(await jwks()));
      app.post('/api/v1/auth/keys/rotate', requirePerm('admin:sso'), async (req, res) => {
        await db.query('UPDATE signing_keys SET active=false');
        signing = await loadOrCreateKey(db, true);
        await db.tx((q) => audit(q, SVC, req, 'signing_key', signing.kid, 'ROTATE'));
        res.json({ kid: signing.kid });
      });

      // ---------- Bootstrap del administrador ----------
      const { rows: anyCred } = await db.query('SELECT 1 FROM credentials LIMIT 1');
      if (!anyCred.length) {
        const pwd = env('BOOTSTRAP_ADMIN_PASSWORD', 'TeamHub#Admin2026');
        await db.query('INSERT INTO credentials (user_id, email, password_hash, password_changed_at) VALUES ($1,$2,$3, now())', [
          env('BOOTSTRAP_ADMIN_ID', '00000000-0000-4000-8000-000000000001'), env('BOOTSTRAP_ADMIN_EMAIL', 'admin@teamhub.local').toLowerCase(), await hashPassword(pwd),
        ]);
      }

      // ---------- Emisión de tokens ----------
      async function issueAccess(claims, extra = {}) {
        return new SignJWT({ email: claims.email, name: claims.name, roles: claims.roles, perms: claims.perms, teams: claims.teams, leadTeams: claims.leadTeams, ...extra })
          .setProtectedHeader({ alg: 'RS256', kid: signing.kid }).setSubject(claims.sub).setIssuer(ISS).setAudience(AUD)
          .setIssuedAt().setExpirationTime(`${ACCESS_TTL}s`).sign(signing.privateKey);
      }
      async function startSession(req, res, userId, { remember = false, method = 'password' } = {}) {
        const claims = await callService('user', 'GET', `/internal/users/${userId}/claims`);
        if (claims.status === 'INACTIVE') throw new ApiError(403, 'AUTH-004', 'Tu cuenta está desactivada. Contacta a tu administrador.');
        const rt = randomToken(48);
        const family = crypto.randomUUID();
        await db.tx(async (q) => {
          await q.query(`INSERT INTO refresh_tokens (user_id, token_hash, family_id, device, ip, remember, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + interval '${REFRESH_DAYS} days')`, [
            userId, sha256(rt), family, String(req.headers['user-agent'] || '').slice(0, 200), req.ip, remember,
          ]);
          await q.query('UPDATE credentials SET failed_attempts=0, locked_until=NULL WHERE user_id=$1', [userId]);
          await enqueue(q, SVC, 'auth.logged_in', { userId, method, at: new Date().toISOString() }, userId);
          await audit(q, SVC, { ...req, user: { sub: userId, name: claims.name } }, 'session', userId, 'LOGIN', { method });
          if (claims.status === 'INVITED') await enqueue(q, SVC, 'user.activated', { userId }, userId);
        });
        res.cookie(COOKIE, rt, cookieOpts(remember));
        const s = await getSettings();
        const { rows } = await db.query('SELECT password_changed_at, password_hash, mfa_enabled FROM credentials WHERE user_id=$1', [userId]);
        const c = rows[0] || {};
        const passwordExpired = method === 'password' && s.passwordMaxAgeDays > 0 && c.password_changed_at && Date.now() - new Date(c.password_changed_at).getTime() > s.passwordMaxAgeDays * 86400000;
        const mfaSetupRequired = s.mfaRequiredForAdmins && claims.roles.includes('ADMIN') && !c.mfa_enabled;
        return { accessToken: await issueAccess(claims, { sid: family }), expiresIn: ACCESS_TTL, passwordExpired: !!passwordExpired, mfaSetupRequired, idleTimeoutMinutes: s.idleTimeoutMinutes };
      }

      async function enforcedSsoFor(email) {
        const domain = email.split('@')[1];
        const { rows } = await db.query('SELECT id, display_name FROM identity_providers WHERE enabled AND enforce_sso AND $1 = ANY(allowed_domains) LIMIT 1', [domain]);
        return rows[0] || null;
      }

      // ---------- Login (UC-01) ----------
      app.post('/api/v1/auth/login', async (req, res) => {
        const email = v.email(req.body.email, 'email', { required: true });
        const password = String(req.body.password || '');
        const enforced = await enforcedSsoFor(email);
        if (enforced) throw new ApiError(403, 'AUTH-005', `Tu organización requiere ingresar con ${enforced.display_name}.`, { providerId: enforced.id });
        const { rows } = await db.query('SELECT * FROM credentials WHERE lower(email)=$1', [email]);
        const c = rows[0];
        if (!c) { await verifyPassword(password, '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'); throw genericFail(); }
        if (c.locked_until && new Date(c.locked_until) > new Date()) throw new ApiError(423, 'AUTH-002', 'Cuenta bloqueada temporalmente. Intenta en 15 minutos.', { lockedUntil: c.locked_until });
        if (c.status === 'INACTIVE') throw new ApiError(403, 'AUTH-004', 'Tu cuenta está desactivada. Contacta a tu administrador.');
        const ok = await verifyPassword(password, c.password_hash);
        if (!ok) {
          const attempts = c.failed_attempts + 1;
          await db.tx(async (q) => {
            if (attempts >= 5) {
              await q.query("UPDATE credentials SET failed_attempts=0, locked_until=now() + interval '15 minutes' WHERE user_id=$1", [c.user_id]);
              await enqueue(q, SVC, 'auth.email_requested', { to: c.email, userId: c.user_id, template: 'account_locked', vars: { minutes: 15 } }, c.user_id);
              await audit(q, SVC, { ...req, user: { sub: c.user_id } }, 'session', c.user_id, 'LOCKED', { attempts });
            } else {
              await q.query('UPDATE credentials SET failed_attempts=$2 WHERE user_id=$1', [c.user_id, attempts]);
            }
          });
          if (attempts >= 5) throw new ApiError(423, 'AUTH-002', 'Cuenta bloqueada temporalmente. Intenta en 15 minutos.');
          throw genericFail();
        }
        if (c.mfa_enabled) {
          const mfaToken = await new SignJWT({ typ: 'mfa', remember: !!req.body.remember }).setProtectedHeader({ alg: 'RS256', kid: signing.kid }).setSubject(c.user_id).setIssuer(ISS).setAudience('teamhub-mfa').setExpirationTime('5m').sign(signing.privateKey);
          return res.json({ mfaRequired: true, mfaToken });
        }
        res.json(await startSession(req, res, c.user_id, { remember: !!req.body.remember }));
      });

      app.post('/api/v1/auth/mfa/challenge', async (req, res) => {
        let p;
        try { ({ payload: p } = await jwtVerify(String(req.body.mfaToken || ''), signing.publicKey, { issuer: ISS, audience: 'teamhub-mfa' })); } catch { throw new ApiError(401, 'AUTH-006', 'La verificación expiró. Vuelve a ingresar.'); }
        const { rows } = await db.query('SELECT mfa_secret FROM credentials WHERE user_id=$1', [p.sub]);
        if (!rows[0] || !verifyTotp(decrypt(rows[0].mfa_secret), req.body.code)) throw new ApiError(401, 'AUTH-007', 'Código incorrecto.');
        res.json(await startSession(req, res, p.sub, { remember: !!p.remember, method: 'password+mfa' }));
      });

      // ---------- Refresh con rotación y detección de reutilización ----------
      app.post('/api/v1/auth/refresh', async (req, res) => {
        if (req.headers['x-requested-with'] !== 'teamhub') throw forbidden('Solicitud no permitida.');
        const rt = req.cookies?.[COOKIE];
        if (!rt) throw new ApiError(401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.');
        const s = await getSettings();
        const result = await db.tx(async (q) => {
          const { rows } = await q.query('SELECT * FROM refresh_tokens WHERE token_hash=$1 FOR UPDATE', [sha256(rt)]);
          const t = rows[0];
          if (!t) return { error: 'invalid' };
          // Periodo de gracia (15 s): dos pestañas o solicitudes simultáneas pueden presentar el mismo token recién rotado.
          const graceful = t.revoked_at && t.replaced_by && Date.now() - new Date(t.revoked_at).getTime() < 15000;
          if (t.revoked_at && !graceful) {
            await q.query('UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id=$1', [t.family_id]);
            await audit(q, SVC, { ...req, user: { sub: t.user_id } }, 'session', t.user_id, 'TOKEN_REUSE', { family: t.family_id });
            return { error: 'reuse' };
          }
          if (new Date(t.expires_at) < new Date()) return { error: 'expired' };
          if (Date.now() - new Date(t.last_used_at).getTime() > (s.idleTimeoutMinutes + ACCESS_TTL / 60) * 60000) {
            await q.query('UPDATE refresh_tokens SET revoked_at=now() WHERE id=$1', [t.id]);
            return { error: 'idle' };
          }
          const next = randomToken(48);
          const { rows: ins } = await q.query('INSERT INTO refresh_tokens (user_id, token_hash, family_id, device, ip, remember, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [t.user_id, sha256(next), t.family_id, t.device, req.ip, t.remember, t.expires_at]);
          if (!graceful) await q.query('UPDATE refresh_tokens SET revoked_at=now(), replaced_by=$2 WHERE id=$1', [t.id, ins[0].id]);
          return { userId: t.user_id, next, remember: t.remember, family: t.family_id };
        });
        if (result.error) { res.clearCookie(COOKIE, cookieOpts(false)); throw new ApiError(401, 'AUTH-003', 'Tu sesión expiró. Vuelve a ingresar.'); }
        const claims = await callService('user', 'GET', `/internal/users/${result.userId}/claims`);
        if (claims.status === 'INACTIVE') { res.clearCookie(COOKIE, cookieOpts(false)); throw new ApiError(403, 'AUTH-004', 'Tu cuenta está desactivada.'); }
        res.cookie(COOKIE, result.next, cookieOpts(result.remember));
        res.json({ accessToken: await issueAccess(claims, { sid: result.family }), expiresIn: ACCESS_TTL, idleTimeoutMinutes: s.idleTimeoutMinutes });
      });

      app.post('/api/v1/auth/logout', async (req, res) => {
        const rt = req.cookies?.[COOKIE];
        if (rt) {
          const { rows } = await db.query('SELECT user_id, family_id FROM refresh_tokens WHERE token_hash=$1', [sha256(rt)]);
          if (rows[0]) {
            await db.tx(async (q) => {
              if (req.body?.all) await q.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [rows[0].user_id]);
              else await q.query('UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=$1 AND revoked_at IS NULL', [rows[0].family_id]);
              await audit(q, SVC, { ...req, user: { sub: rows[0].user_id } }, 'session', rows[0].user_id, req.body?.all ? 'LOGOUT_ALL' : 'LOGOUT');
            });
          }
        }
        res.clearCookie(COOKIE, cookieOpts(false));
        res.json({ ok: true });
      });

      // ---------- Sesiones activas ----------
      app.get('/api/v1/auth/sessions', requireUser, async (req, res) => {
        const { rows } = await db.query(`SELECT DISTINCT ON (family_id) family_id, device, ip, created_at, last_used_at FROM refresh_tokens WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY family_id, created_at DESC`, [req.user.sub]);
        res.json({ items: rows.map((r) => ({ id: r.family_id, device: r.device, ip: r.ip, createdAt: r.created_at, lastUsedAt: r.last_used_at, current: r.family_id === req.user.sid })) });
      });
      app.delete('/api/v1/auth/sessions/:id', requireUser, async (req, res) => {
        await db.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND family_id=$2 AND revoked_at IS NULL', [req.user.sub, req.params.id]);
        res.status(204).end();
      });

      // ---------- Seguridad de la cuenta ----------
      app.get('/api/v1/auth/security', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT password_hash IS NOT NULL AS has_password, mfa_enabled, password_changed_at FROM credentials WHERE user_id=$1', [req.user.sub]);
        res.json({ hasPassword: !!rows[0]?.has_password, mfaEnabled: !!rows[0]?.mfa_enabled, passwordChangedAt: rows[0]?.password_changed_at || null });
      });
      app.post('/api/v1/auth/password/policy-check', async (req, res) => res.json({ errors: await checkPasswordPolicy(String(req.body.password || ''), String(req.body.email || '')) }));

      // ---------- Recuperar / cambiar contraseña (UC-04, UC-05) ----------
      app.post('/api/v1/auth/password/forgot', async (req, res) => {
        const email = v.email(req.body.email, 'email', { required: true });
        const { rows } = await db.query("SELECT user_id, email FROM credentials WHERE lower(email)=$1 AND status <> 'INACTIVE'", [email]);
        if (rows[0]) {
          const token = randomToken(32);
          await db.tx(async (q) => {
            await q.query("UPDATE one_time_tokens SET used_at=now() WHERE user_id=$1 AND kind='RESET' AND used_at IS NULL", [rows[0].user_id]);
            await q.query("INSERT INTO one_time_tokens (token_hash, user_id, kind, expires_at) VALUES ($1,$2,'RESET', now() + interval '30 minutes')", [sha256(token), rows[0].user_id]);
            await enqueue(q, SVC, 'auth.email_requested', { to: rows[0].email, userId: rows[0].user_id, template: 'password_reset', vars: { link: `${PUBLIC_URL()}/restablecer?token=${token}`, minutes: 30 } }, rows[0].user_id);
          });
        }
        res.json({ message: 'Si el correo existe, te enviaremos un enlace para restablecer tu contraseña.' });
      });
      async function consumeToken(q, token, kind) {
        const { rows } = await q.query('SELECT * FROM one_time_tokens WHERE token_hash=$1 AND kind=$2 FOR UPDATE', [sha256(String(token || '')), kind]);
        const t = rows[0];
        if (!t || t.used_at || new Date(t.expires_at) < new Date()) throw new ApiError(410, 'AUTH-008', 'El enlace expiró o ya fue usado. Solicita uno nuevo.');
        await q.query('UPDATE one_time_tokens SET used_at=now() WHERE token_hash=$1', [t.token_hash]);
        return t;
      }
      app.post('/api/v1/auth/password/reset', async (req, res) => {
        const password = String(req.body.password || '');
        await db.tx(async (q) => {
          const t = await consumeToken(q, req.body.token, 'RESET');
          const { rows } = await q.query('SELECT email FROM credentials WHERE user_id=$1', [t.user_id]);
          const errors = await checkPasswordPolicy(password, rows[0].email);
          if (errors.length) throw badRequest('AUTH-009', errors[0], { errors });
          await q.query('UPDATE credentials SET password_hash=$2, password_changed_at=now(), failed_attempts=0, locked_until=NULL WHERE user_id=$1', [t.user_id, await hashPassword(password)]);
          await q.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [t.user_id]);
          await audit(q, SVC, { ...req, user: { sub: t.user_id } }, 'credential', t.user_id, 'PASSWORD_RESET');
        });
        res.json({ ok: true });
      });
      app.put('/api/v1/auth/password', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT email, password_hash FROM credentials WHERE user_id=$1', [req.user.sub]);
        const c = rows[0];
        if (!c) throw notFound('Credencial');
        if (c.password_hash && !(await verifyPassword(String(req.body.currentPassword || ''), c.password_hash))) throw new ApiError(401, 'AUTH-010', 'La contraseña actual no es correcta.');
        const errors = await checkPasswordPolicy(String(req.body.newPassword || ''), c.email);
        if (errors.length) throw badRequest('AUTH-009', errors[0], { errors });
        if (c.password_hash && (await verifyPassword(String(req.body.newPassword), c.password_hash))) throw badRequest('AUTH-011', 'La nueva contraseña debe ser distinta de la actual.');
        await db.tx(async (q) => {
          await q.query('UPDATE credentials SET password_hash=$2, password_changed_at=now() WHERE user_id=$1', [req.user.sub, await hashPassword(String(req.body.newPassword))]);
          await q.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND family_id <> $2 AND revoked_at IS NULL', [req.user.sub, req.user.sid || '00000000-0000-0000-0000-000000000000']);
          await audit(q, SVC, req, 'credential', req.user.sub, 'PASSWORD_CHANGE');
        });
        res.json({ ok: true });
      });

      // ---------- Invitaciones ----------
      app.get('/api/v1/auth/invitations/:token', async (req, res) => {
        const { rows } = await db.query("SELECT t.expires_at, t.used_at, c.email FROM one_time_tokens t JOIN credentials c ON c.user_id=t.user_id WHERE t.token_hash=$1 AND t.kind='INVITE'", [sha256(req.params.token)]);
        const t = rows[0];
        if (!t || t.used_at || new Date(t.expires_at) < new Date()) throw new ApiError(410, 'AUTH-008', 'La invitación expiró o ya fue usada.');
        const { rows: prov } = await db.query('SELECT id, type, display_name FROM identity_providers WHERE enabled ORDER BY sort_order, display_name');
        res.json({ email: t.email, providers: prov.map((p) => ({ id: p.id, type: p.type, displayName: p.display_name })) });
      });
      app.post('/api/v1/auth/invitations/accept', async (req, res) => {
        const password = String(req.body.password || '');
        const userId = await db.tx(async (q) => {
          const t = await consumeToken(q, req.body.token, 'INVITE');
          const { rows } = await q.query('SELECT email FROM credentials WHERE user_id=$1', [t.user_id]);
          const errors = await checkPasswordPolicy(password, rows[0].email);
          if (errors.length) throw badRequest('AUTH-009', errors[0], { errors });
          await q.query("UPDATE credentials SET password_hash=$2, password_changed_at=now(), status='ACTIVE' WHERE user_id=$1", [t.user_id, await hashPassword(password)]);
          await enqueue(q, SVC, 'user.activated', { userId: t.user_id }, t.user_id);
          return t.user_id;
        });
        res.json(await startSession(req, res, userId, { method: 'invitation' }));
      });

      // ---------- MFA (UC-06) ----------
      app.post('/api/v1/auth/mfa/setup', requireUser, async (req, res) => {
        const secret = newTotpSecret();
        await db.query('UPDATE credentials SET pending_mfa_secret=$2 WHERE user_id=$1', [req.user.sub, encrypt(secret)]);
        const issuer = encodeURIComponent((await getSettings()).orgName || 'TeamHub');
        const uri = `otpauth://totp/${issuer}:${encodeURIComponent(req.user.email)}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
        res.json({ secret, otpauthUrl: uri, qrDataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
      });
      app.post('/api/v1/auth/mfa/verify', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT pending_mfa_secret FROM credentials WHERE user_id=$1', [req.user.sub]);
        const secret = decrypt(rows[0]?.pending_mfa_secret);
        if (!secret || !verifyTotp(secret, req.body.code)) throw new ApiError(422, 'AUTH-007', 'Código incorrecto. Revisa la hora de tu teléfono e inténtalo de nuevo.');
        await db.tx(async (q) => {
          await q.query('UPDATE credentials SET mfa_secret=pending_mfa_secret, pending_mfa_secret=NULL, mfa_enabled=true WHERE user_id=$1', [req.user.sub]);
          await audit(q, SVC, req, 'credential', req.user.sub, 'MFA_ENABLED');
        });
        res.json({ mfaEnabled: true });
      });
      app.post('/api/v1/auth/mfa/disable', requireUser, async (req, res) => {
        const s = await getSettings();
        if (s.mfaRequiredForAdmins && req.user.roles?.includes('ADMIN')) throw forbidden('El MFA es obligatorio para administradores.');
        const { rows } = await db.query('SELECT mfa_secret FROM credentials WHERE user_id=$1', [req.user.sub]);
        if (!verifyTotp(decrypt(rows[0]?.mfa_secret), req.body.code)) throw new ApiError(422, 'AUTH-007', 'Código incorrecto.');
        await db.tx(async (q) => {
          await q.query('UPDATE credentials SET mfa_enabled=false, mfa_secret=NULL WHERE user_id=$1', [req.user.sub]);
          await audit(q, SVC, req, 'credential', req.user.sub, 'MFA_DISABLED');
        });
        res.json({ mfaEnabled: false });
      });

      // ---------- Proveedores de identidad: público ----------
      app.get('/api/v1/auth/providers', async (_req, res) => {
        const { rows } = await db.query('SELECT id, type, display_name FROM identity_providers WHERE enabled ORDER BY sort_order, display_name');
        res.json({ items: rows.map((p) => ({ id: p.id, type: p.type, displayName: p.display_name })) });
      });
      app.post('/api/v1/auth/sso/discover', async (req, res) => {
        const email = v.email(req.body.email, 'email', { required: true });
        const domain = email.split('@')[1];
        const { rows } = await db.query('SELECT id, display_name FROM identity_providers WHERE enabled AND $1 = ANY(allowed_domains) ORDER BY sort_order LIMIT 1', [domain]);
        if (!rows[0]) throw notFound('Proveedor SSO para tu dominio');
        res.json({ providerId: rows[0].id, displayName: rows[0].display_name, url: `/api/v1/auth/sso/${rows[0].id}?login_hint=${encodeURIComponent(email)}` });
      });

      const loadProvider = async (id) => {
        const { rows } = await db.query('SELECT * FROM identity_providers WHERE id=$1', [id]);
        const r = rows[0];
        return r && { id: r.id, type: r.type, protocol: r.protocol, displayName: r.display_name, issuer: r.issuer, metadataUrl: r.metadata_url, clientId: r.client_id, secretRef: r.secret_ref, idpCert: r.idp_cert, config: r.config || {}, allowedDomains: r.allowed_domains || [], autoProvision: r.auto_provision, enforceSso: r.enforce_sso, defaultRole: r.default_role, enabled: r.enabled, sortOrder: r.sort_order, lastTestAt: r.last_test_at, lastTestOk: r.last_test_ok };
      };
      const redirectUri = (id) => `${env('SSO_CALLBACK_BASE', PUBLIC_URL())}/api/v1/auth/sso/${id}/callback`;
      const frontRedirect = (res, params) => res.redirect(302, `${PUBLIC_URL()}/auth/completar?${new URLSearchParams(params)}`);

      async function beginSso(req, res, p, mode, userId = null) {
        const state = randomToken(24);
        const nonce = randomToken(16);
        const codeVerifier = randomToken(48);
        const binding = randomToken(24);
        await db.query('INSERT INTO sso_states (state, provider_id, code_verifier, nonce, mode, user_id, browser_binding) VALUES ($1,$2,$3,$4,$5,$6,$7)', [state, p.id, codeVerifier, nonce, mode, userId, sha256(binding)]);
        await db.query("DELETE FROM sso_states WHERE created_at < now() - interval '15 minutes'");
        res.cookie('th_sso', binding, { httpOnly: true, sameSite: 'lax', secure: isProd(), path: '/api/v1/auth/sso', maxAge: 15 * 60000 });
        const samlClient = p.protocol === 'SAML' ? await createSamlClient(p, p.idpCert, redirectUri(p.id)) : null;
        return buildAuthUrl(p, { state, nonce, codeVerifier, redirectUri: redirectUri(p.id), loginHint: req.query.login_hint, samlClient });
      }

      // Inicio del flujo SSO (UC-02)
      app.get('/api/v1/auth/sso/:id', async (req, res) => {
        const p = await loadProvider(req.params.id);
        if (!p || !p.enabled) return frontRedirect(res, { status: 'error', code: 'SSO-001', message: 'Proveedor no disponible.' });
        try { res.redirect(302, await beginSso(req, res, p, 'login')); } catch (e) { frontRedirect(res, { status: 'error', code: e.code || 'SSO-002', message: e.message }); }
      });

      // Callback (GET para OIDC/OAuth2, POST para SAML ACS y Apple form_post)
      const callback = async (req, res) => {
        const p = await loadProvider(req.params.id);
        const params = { ...req.query, ...(req.body || {}) };
        let mode = 'login';
        try {
          if (!p || !p.enabled) throw new ApiError(400, 'SSO-001', 'Proveedor no disponible.');
          if (params.error) throw new ApiError(401, 'SSO-003', params.error_description || 'El proveedor canceló el inicio de sesión.');
          const stateKey = p.protocol === 'SAML' ? params.RelayState : params.state;
          const { rows } = await db.query("DELETE FROM sso_states WHERE state=$1 AND created_at > now() - interval '15 minutes' RETURNING *", [String(stateKey || '')]);
          const st = rows[0];
          if (!st || st.provider_id !== p.id) throw new ApiError(400, 'SSO-004', 'La solicitud de inicio de sesión expiró. Inténtalo nuevamente.');
          mode = st.mode;
          // Vinculación con el navegador que inició el flujo (anti login-CSRF). SAML/form_post llegan por POST cross-site sin cookie Lax.
          if (req.method === 'GET' && st.browser_binding !== sha256(String(req.cookies?.th_sso || ''))) throw new ApiError(400, 'SSO-005', 'No se pudo validar el origen de la solicitud.');
          const samlClient = p.protocol === 'SAML' ? await createSamlClient(p, p.idpCert, redirectUri(p.id)) : null;
          const ident = await handleCallback(p, { code: params.code, samlResponse: params.SAMLResponse, codeVerifier: st.code_verifier, nonce: st.nonce, redirectUri: redirectUri(p.id), clientSecret: decrypt(p.secretRef), samlClient });
          if (!ident.email) throw new ApiError(401, 'SSO-006', 'El proveedor no compartió tu correo electrónico.');
          const domain = ident.email.split('@')[1];
          if (p.allowedDomains.length && !p.allowedDomains.includes(domain)) throw new ApiError(403, 'SSO-007', 'Tu cuenta no está autorizada para este proveedor.');
          res.clearCookie('th_sso', { path: '/api/v1/auth/sso' });

          if (st.mode === 'link') {
            const { rows: ex } = await db.query('SELECT user_id FROM external_identities WHERE provider_id=$1 AND subject=$2', [p.id, ident.subject]);
            if (ex[0] && ex[0].user_id !== st.user_id) throw new ApiError(409, 'SSO-008', 'Esa cuenta ya está vinculada a otro usuario.');
            await db.tx(async (q) => {
              await q.query('INSERT INTO external_identities (user_id, provider_id, subject, email_at_idp, email_verified) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (provider_id, subject) DO NOTHING', [st.user_id, p.id, ident.subject, ident.email, ident.emailVerified]);
              await audit(q, SVC, { ...req, user: { sub: st.user_id } }, 'identity', p.id, 'LINK', { provider: p.displayName, email: ident.email });
            });
            return frontRedirect(res, { status: 'ok', mode: 'link', provider: p.displayName });
          }

          // Paso 7: identidad existente → usuario; si no, vincular por correo verificado; si no, aprovisionar.
          let userId;
          const { rows: ex } = await db.query('SELECT user_id FROM external_identities WHERE provider_id=$1 AND subject=$2', [p.id, ident.subject]);
          if (ex[0]) userId = ex[0].user_id;
          else {
            const { rows: cred } = await db.query('SELECT user_id, status FROM credentials WHERE lower(email)=$1', [ident.email]);
            if (cred[0]) {
              if (!ident.emailVerified) throw new ApiError(403, 'SSO-009', 'Tu correo no está verificado en el proveedor. Ingresa con otro método y vincula la cuenta desde tu perfil.');
              userId = cred[0].user_id;
            } else if (p.autoProvision) {
              if (!ident.emailVerified) throw new ApiError(403, 'SSO-009', 'Tu correo no está verificado en el proveedor.');
              const u = await callService('user', 'POST', '/internal/users', { body: { email: ident.email, fullName: ident.name, role: p.defaultRole, provider: p.displayName } });
              userId = u.id;
              await db.query('INSERT INTO credentials (user_id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING', [userId, ident.email]);
            } else {
              throw new ApiError(403, 'SSO-010', 'No tienes una cuenta en TeamHub. Solicita acceso a tu administrador.');
            }
            await db.query('INSERT INTO external_identities (user_id, provider_id, subject, email_at_idp, email_verified) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [userId, p.id, ident.subject, ident.email, ident.emailVerified]);
          }
          const { rows: cs } = await db.query('SELECT status FROM credentials WHERE user_id=$1', [userId]);
          if (cs[0]?.status === 'INACTIVE') throw new ApiError(403, 'AUTH-004', 'Tu cuenta está desactivada.');
          await db.query("UPDATE credentials SET status='ACTIVE' WHERE user_id=$1 AND status='INVITED'", [userId]);
          await db.query('UPDATE external_identities SET last_login_at=now() WHERE provider_id=$1 AND subject=$2', [p.id, ident.subject]);
          await startSession(req, res, userId, { remember: false, method: `sso:${p.type.toLowerCase()}` });
          return frontRedirect(res, { status: 'ok', mode: 'login' });
        } catch (e) {
          return frontRedirect(res, { status: 'error', mode, code: e.code || 'SSO-999', message: e.status && e.status < 500 ? e.message : 'No se pudo completar el inicio de sesión con el proveedor.' });
        }
      };
      app.get('/api/v1/auth/sso/:id/callback', callback);
      app.post('/api/v1/auth/sso/:id/callback', callback);

      // ---------- Identidades vinculadas (UC-02b) ----------
      app.get('/api/v1/me/identities', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT e.id, e.email_at_idp, e.linked_at, e.last_login_at, p.id AS provider_id, p.type, p.display_name FROM external_identities e JOIN identity_providers p ON p.id=e.provider_id WHERE e.user_id=$1 ORDER BY e.linked_at', [req.user.sub]);
        const { rows: prov } = await db.query('SELECT id, type, display_name FROM identity_providers WHERE enabled ORDER BY sort_order');
        res.json({ items: rows.map((r) => ({ id: r.id, providerId: r.provider_id, type: r.type, displayName: r.display_name, email: r.email_at_idp, linkedAt: r.linked_at, lastLoginAt: r.last_login_at })), available: prov.map((p) => ({ id: p.id, type: p.type, displayName: p.display_name })) });
      });
      app.post('/api/v1/me/identities/link-start', requireUser, async (req, res) => {
        const p = await loadProvider(v.uuid(req.body.providerId, 'providerId', { required: true }));
        if (!p?.enabled) throw notFound('Proveedor');
        res.json({ url: await beginSso(req, res, p, 'link', req.user.sub) });
      });
      app.delete('/api/v1/me/identities/:id', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT password_hash IS NOT NULL AS has_pwd FROM credentials WHERE user_id=$1', [req.user.sub]);
        const { rows: cnt } = await db.query('SELECT count(*)::int AS n FROM external_identities WHERE user_id=$1', [req.user.sub]);
        if (!rows[0]?.has_pwd && cnt[0].n <= 1) throw badRequest('SSO-040', 'Define una contraseña antes de desvincular tu único método de acceso.');
        await db.tx(async (q) => {
          await q.query('DELETE FROM external_identities WHERE id=$1 AND user_id=$2', [req.params.id, req.user.sub]);
          await audit(q, SVC, req, 'identity', req.params.id, 'UNLINK');
        });
        res.status(204).end();
      });

      // ---------- Administración de proveedores (UC-11b) ----------
      const publicProvider = (p) => ({ ...p, secretRef: undefined, hasSecret: !!p.secretRef, idpCert: p.idpCert ? '•••• (configurado)' : null, hasCert: !!p.idpCert, redirectUri: redirectUri(p.id) });
      app.get('/api/v1/admin/identity-providers', requirePerm('admin:sso'), async (_req, res) => {
        const { rows } = await db.query('SELECT id FROM identity_providers ORDER BY sort_order, display_name');
        const items = [];
        for (const r of rows) items.push(publicProvider(await loadProvider(r.id)));
        res.json({ items, presets: PRESETS, callbackBase: `${env('SSO_CALLBACK_BASE', PUBLIC_URL())}/api/v1/auth/sso/{id}/callback`, spEntityId: 'teamhub' });
      });
      const readProviderBody = (b, current = {}) => {
        const type = v.enum(b.type ?? current.type, 'type', Object.keys(PRESETS), { required: true });
        const domains = (Array.isArray(b.allowedDomains) ? b.allowedDomains : String(b.allowedDomains ?? (current.allowedDomains || []).join(',')).split(','))
          .map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
        return {
          type, protocol: PRESETS[type].protocol,
          displayName: v.str(b.displayName ?? current.displayName ?? PRESETS[type].displayName, 'displayName', { required: true, max: 60 }),
          issuer: v.str(b.issuer ?? current.issuer, 'issuer', { max: 400 }),
          metadataUrl: v.str(b.metadataUrl ?? current.metadataUrl, 'metadataUrl', { max: 400 }),
          clientId: v.str(b.clientId ?? current.clientId, 'clientId', { max: 200 }),
          config: { ...(current.config || {}), ...(b.config || {}) },
          allowedDomains: domains,
          autoProvision: b.autoProvision ?? current.autoProvision ?? false,
          enforceSso: b.enforceSso ?? current.enforceSso ?? false,
          defaultRole: b.defaultRole ?? current.defaultRole ?? 'MEMBER',
          sortOrder: Number(b.sortOrder ?? current.sortOrder ?? 0),
        };
      };
      app.post('/api/v1/admin/identity-providers', requirePerm('admin:sso'), async (req, res) => {
        const p = readProviderBody(req.body);
        const id = await db.tx(async (q) => {
          const { rows } = await q.query(`INSERT INTO identity_providers (type, protocol, display_name, issuer, metadata_url, client_id, secret_ref, idp_cert, config, allowed_domains, auto_provision, enforce_sso, default_role, sort_order, enabled)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,false) RETURNING id`,
          [p.type, p.protocol, p.displayName, p.issuer, p.metadataUrl, p.clientId, encrypt(req.body.clientSecret), req.body.idpCert || null, JSON.stringify(p.config), p.allowedDomains, !!p.autoProvision, !!p.enforceSso, p.defaultRole, p.sortOrder]);
          await audit(q, SVC, req, 'identity_provider', rows[0].id, 'CREATE', { ...p });
          return rows[0].id;
        });
        res.status(201).json(publicProvider(await loadProvider(id)));
      });
      app.put('/api/v1/admin/identity-providers/:id', requirePerm('admin:sso'), async (req, res) => {
        const cur = await loadProvider(req.params.id);
        if (!cur) throw notFound('Proveedor');
        const p = readProviderBody(req.body, cur);
        const secret = req.body.clientSecret ? encrypt(req.body.clientSecret) : cur.secretRef;
        const cert = req.body.idpCert && !req.body.idpCert.startsWith('••••') ? req.body.idpCert : cur.idpCert;
        let enabled = req.body.enabled ?? cur.enabled;
        if (enabled && !cur.enabled && !cur.lastTestOk) throw badRequest('SSO-041', 'Prueba la conexión con éxito antes de habilitar el proveedor.');
        await db.tx(async (q) => {
          await q.query(`UPDATE identity_providers SET type=$2, protocol=$3, display_name=$4, issuer=$5, metadata_url=$6, client_id=$7, secret_ref=$8, idp_cert=$9, config=$10, allowed_domains=$11,
            auto_provision=$12, enforce_sso=$13, default_role=$14, sort_order=$15, enabled=$16, updated_at=now() WHERE id=$1`,
          [cur.id, p.type, p.protocol, p.displayName, p.issuer, p.metadataUrl, p.clientId, secret, cert, JSON.stringify(p.config), p.allowedDomains, !!p.autoProvision, !!p.enforceSso, p.defaultRole, p.sortOrder, !!enabled]);
          await audit(q, SVC, req, 'identity_provider', cur.id, 'UPDATE', { displayName: p.displayName, enabled, allowedDomains: p.allowedDomains, enforceSso: p.enforceSso, autoProvision: p.autoProvision });
        });
        res.json(publicProvider(await loadProvider(cur.id)));
      });
      app.post('/api/v1/admin/identity-providers/:id/test', requirePerm('admin:sso'), async (req, res) => {
        const p = await loadProvider(req.params.id);
        if (!p) throw notFound('Proveedor');
        try {
          const r = await testProvider(p, decrypt(p.secretRef), p.idpCert);
          await db.query('UPDATE identity_providers SET last_test_at=now(), last_test_ok=true WHERE id=$1', [p.id]);
          res.json(r);
        } catch (e) {
          await db.query('UPDATE identity_providers SET last_test_at=now(), last_test_ok=false WHERE id=$1', [p.id]);
          throw new ApiError(422, e.code || 'SSO-050', e.message || 'La prueba de conexión falló.');
        }
      });
      app.delete('/api/v1/admin/identity-providers/:id', requirePerm('admin:sso'), async (req, res) => {
        await db.tx(async (q) => {
          await q.query('DELETE FROM identity_providers WHERE id=$1', [req.params.id]);
          await audit(q, SVC, req, 'identity_provider', req.params.id, 'DELETE');
        });
        res.status(204).end();
      });

      // ---------- Eventos ----------
      await bus.subscribe(['user.invited', 'user.deactivated', 'user.reactivated', 'user.updated', 'settings.updated'], idempotent(db, async (evt) => {
        const d = evt.data;
        if (evt.type === 'settings.updated') return invalidateSettings();
        if (evt.type === 'user.invited') {
          const token = randomToken(32);
          await db.tx(async (q) => {
            await q.query("INSERT INTO credentials (user_id, email, status) VALUES ($1,$2,'INVITED') ON CONFLICT (user_id) DO UPDATE SET email=EXCLUDED.email", [d.userId, d.email]);
            await q.query("UPDATE one_time_tokens SET used_at=now() WHERE user_id=$1 AND kind='INVITE' AND used_at IS NULL", [d.userId]);
            await q.query("INSERT INTO one_time_tokens (token_hash, user_id, kind, expires_at) VALUES ($1,$2,'INVITE', now() + interval '7 days')", [sha256(token), d.userId]);
            await enqueue(q, SVC, 'auth.email_requested', { to: d.email, userId: d.userId, template: 'invitation', vars: { name: d.fullName, invitedBy: d.invitedBy, link: `${PUBLIC_URL()}/invitacion?token=${token}`, days: 7 } }, d.userId);
          });
        } else if (evt.type === 'user.deactivated') {
          await db.query("UPDATE credentials SET status='INACTIVE' WHERE user_id=$1", [d.userId]);
          await db.query('UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [d.userId]);
        } else if (evt.type === 'user.reactivated') {
          await db.query("UPDATE credentials SET status='ACTIVE' WHERE user_id=$1", [d.userId]);
        } else if (evt.type === 'user.updated' && d.email) {
          await db.query('UPDATE credentials SET email=$2 WHERE user_id=$1', [d.id, d.email]);
        }
      }));

      app.get('/internal/jwks', requireInternal, async (_req, res) => res.json(await jwks()));
    },
  });
}

async function loadOrCreateKey(db, force = false) {
  const { rows } = await db.query('SELECT * FROM signing_keys WHERE active ORDER BY created_at DESC LIMIT 1');
  if (rows[0] && !force) {
    const priv = JSON.parse(decrypt(rows[0].private_jwk));
    return { kid: rows[0].kid, privateKey: await importJWK(priv, 'RS256'), publicKey: await importJWK(rows[0].public_jwk, 'RS256') };
  }
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true, modulusLength: 2048 });
  const kid = `k-${Date.now().toString(36)}`;
  const pub = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const priv = { ...(await exportJWK(privateKey)), kid, alg: 'RS256' };
  await db.query('INSERT INTO signing_keys (kid, private_jwk, public_jwk) VALUES ($1,$2,$3)', [kid, encrypt(JSON.stringify(priv)), JSON.stringify(pub)]);
  return { kid, privateKey, publicKey };
}

if (import.meta.url === `file://${process.argv[1]}`) start();
