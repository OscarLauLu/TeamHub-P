// User & Org Service: usuarios, equipos, roles/permisos, parámetros de organización y auditoría central.
import { bootService, requireUser, requirePerm, requireInternal, audit, notFound, badRequest, conflict, diffObjects, pageParams, forbidden } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { DEFAULT_SETTINGS } from '../../packages/common/client.js';
import { PERMISSIONS, SYSTEM_ROLES } from '../../packages/common/permissions.js';
import { env } from '../../packages/common/config.js';
import { v } from '../../packages/common/util.js';

const SVC = 'user';
const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS organization (
  id int PRIMARY KEY DEFAULT 1,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email varchar(150) NOT NULL,
  full_name varchar(120) NOT NULL,
  job_title varchar(80),
  avatar_url text,
  status varchar(10) NOT NULL DEFAULT 'INVITED',
  last_login_at timestamptz,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz, updated_by uuid, version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email ON users (lower(email));
CREATE TABLE IF NOT EXISTS teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(80) NOT NULL,
  description varchar(250),
  leader_id uuid REFERENCES users(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at timestamptz, updated_by uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_teams_name ON teams (lower(name));
CREATE TABLE IF NOT EXISTS team_members (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE TABLE IF NOT EXISTS roles (
  code varchar(20) PRIMARY KEY,
  name varchar(60) NOT NULL,
  is_system boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role_code varchar(20) NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission varchar(60) NOT NULL,
  PRIMARY KEY (role_code, permission)
);
CREATE TABLE IF NOT EXISTS user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_code varchar(20) NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_code)
);
CREATE TABLE IF NOT EXISTS central_audit (
  id bigserial PRIMARY KEY,
  service varchar(20) NOT NULL,
  entity varchar(40) NOT NULL,
  entity_id varchar(60),
  action varchar(20) NOT NULL,
  actor_id uuid,
  actor_name varchar(120),
  ip varchar(60),
  diff jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_central_audit_at ON central_audit (at DESC);
`;

const USER_COLS = 'id, email, full_name, job_title, avatar_url, status, last_login_at, preferences, created_at';
const mapUser = (r) => r && ({ id: r.id, email: r.email, fullName: r.full_name, jobTitle: r.job_title, avatarUrl: r.avatar_url, status: r.status, lastLoginAt: r.last_login_at, preferences: r.preferences || {}, createdAt: r.created_at, roles: r.roles, teams: r.teams });

export async function start() {
  return bootService({
    name: SVC, schema: 'org', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      await seed(db);

      // ---------- helpers ----------
      const getSettings = async () => {
        const { rows } = await db.query('SELECT settings FROM organization WHERE id = 1');
        return { ...DEFAULT_SETTINGS, ...(rows[0]?.settings || {}) };
      };
      async function loadUser(q, id) {
        const { rows } = await q.query(`SELECT ${USER_COLS},
          COALESCE((SELECT array_agg(role_code) FROM user_roles ur WHERE ur.user_id = u.id), '{}') AS roles,
          COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'leaderId', t.leader_id)) FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = u.id AND t.active), '[]'::json) AS teams
          FROM users u WHERE u.id = $1`, [id]);
        return rows[0] ? mapUser(rows[0]) : null;
      }
      async function claims(q, id) {
        const u = await loadUser(q, id);
        if (!u) return null;
        const { rows: perms } = await q.query('SELECT DISTINCT permission FROM role_permissions rp JOIN user_roles ur ON ur.role_code = rp.role_code WHERE ur.user_id = $1', [id]);
        const { rows: lead } = await q.query('SELECT id FROM teams WHERE leader_id = $1 AND active', [id]);
        return {
          sub: u.id, email: u.email, name: u.fullName, status: u.status, roles: u.roles,
          perms: perms.map((p) => p.permission),
          teams: u.teams.map((t) => t.id), leadTeams: lead.map((t) => t.id),
          tz: u.preferences?.timezone || 'America/Lima',
        };
      }
      async function teamSnapshot(q, teamId) {
        const { rows } = await q.query(`SELECT t.id, t.name, t.description, t.leader_id, t.active,
          COALESCE((SELECT array_agg(user_id) FROM team_members WHERE team_id = t.id), '{}') AS member_ids FROM teams t WHERE t.id = $1`, [teamId]);
        const t = rows[0];
        return t && { id: t.id, name: t.name, description: t.description, leaderId: t.leader_id, active: t.active, memberIds: t.member_ids };
      }
      const userEvent = (u) => ({ id: u.id, email: u.email, fullName: u.fullName, status: u.status, jobTitle: u.jobTitle, avatarUrl: u.avatarUrl, roles: u.roles, teamIds: (u.teams || []).map((t) => t.id) });

      // ---------- Perfil propio ----------
      app.get('/api/v1/me', requireUser, async (req, res) => {
        const u = await loadUser(db, req.user.sub);
        if (!u) throw notFound('Usuario');
        const c = await claims(db, u.id);
        res.json({ ...u, permissions: c.perms, leadTeams: c.leadTeams });
      });
      app.patch('/api/v1/me', requireUser, async (req, res) => {
        const before = await loadUser(db, req.user.sub);
        const fullName = v.str(req.body.fullName, 'fullName', { max: 120 }) ?? before.fullName;
        const jobTitle = req.body.jobTitle !== undefined ? v.str(req.body.jobTitle, 'jobTitle', { max: 80 }) : before.jobTitle;
        let avatarUrl = req.body.avatarUrl !== undefined ? req.body.avatarUrl : before.avatarUrl;
        if (avatarUrl && (!/^data:image\/(png|jpeg|webp);base64,/.test(avatarUrl) || avatarUrl.length > 300000)) throw badRequest('USR-002', 'Avatar inválido (PNG/JPG/WEBP de hasta ~200 KB).');
        await db.tx(async (q) => {
          await q.query('UPDATE users SET full_name=$2, job_title=$3, avatar_url=$4, updated_at=now(), updated_by=$1, version=version+1 WHERE id=$1', [req.user.sub, fullName, jobTitle, avatarUrl]);
          const after = await loadUser(q, req.user.sub);
          await audit(q, SVC, req, 'user', req.user.sub, 'UPDATE', diffObjects(before, after, ['fullName', 'jobTitle']));
          await enqueue(q, SVC, 'user.updated', userEvent(after), after.id);
        });
        res.json(await loadUser(db, req.user.sub));
      });
      app.patch('/api/v1/me/preferences', requireUser, async (req, res) => {
        const allowed = ['theme', 'language', 'defaultModule', 'sidebarCollapsed', 'defaultTeamId', 'reduceMotion', 'density'];
        const patch = {};
        for (const k of allowed) if (req.body[k] !== undefined) patch[k] = req.body[k];
        if (patch.theme && !['light', 'dark', 'system'].includes(patch.theme)) throw badRequest('USR-003', 'Tema inválido.');
        await db.query("UPDATE users SET preferences = preferences || $2::jsonb, updated_at=now() WHERE id=$1", [req.user.sub, JSON.stringify(patch)]);
        res.json((await loadUser(db, req.user.sub)).preferences);
      });

      // ---------- Directorio (para asignar, mencionar, mostrar nombres) ----------
      app.get('/api/v1/directory', requireUser, async (_req, res) => {
        const { rows } = await db.query(`SELECT u.id, u.full_name, u.email, u.avatar_url, u.job_title, u.status,
          COALESCE((SELECT array_agg(team_id) FROM team_members WHERE user_id = u.id), '{}') AS team_ids FROM users u ORDER BY u.full_name`);
        const { rows: teams } = await db.query(`SELECT t.id, t.name, t.leader_id, COALESCE((SELECT array_agg(user_id) FROM team_members WHERE team_id = t.id), '{}') AS member_ids FROM teams t WHERE t.active ORDER BY t.name`);
        res.json({
          users: rows.map((r) => ({ id: r.id, fullName: r.full_name, email: r.email, avatarUrl: r.avatar_url, jobTitle: r.job_title, status: r.status, teamIds: r.team_ids })),
          teams: teams.map((t) => ({ id: t.id, name: t.name, leaderId: t.leader_id, memberIds: t.member_ids })),
        });
      });

      // ---------- Administración de usuarios (UC-08) ----------
      app.get('/api/v1/users', requirePerm('admin:users'), async (req, res) => {
        const q = `%${(req.query.q || '').toLowerCase()}%`;
        const status = req.query.status || null;
        const { rows } = await db.query(`SELECT u.id FROM users u WHERE (lower(u.full_name) LIKE $1 OR lower(u.email) LIKE $1) AND ($2::text IS NULL OR u.status = $2) ORDER BY u.full_name`, [q, status]);
        const items = [];
        for (const r of rows) items.push(await loadUser(db, r.id));
        res.json({ items });
      });
      app.post('/api/v1/users', requirePerm('admin:users'), async (req, res) => {
        const email = v.email(req.body.email, 'email', { required: true });
        const fullName = v.str(req.body.fullName, 'fullName', { required: true, max: 120 });
        const jobTitle = v.str(req.body.jobTitle, 'jobTitle', { max: 80 });
        const roles = Array.isArray(req.body.roles) && req.body.roles.length ? req.body.roles : ['MEMBER'];
        const teamIds = Array.isArray(req.body.teamIds) ? req.body.teamIds : [];
        const { rows: ex } = await db.query('SELECT id FROM users WHERE lower(email) = $1', [email]);
        if (ex.length) throw conflict('USR-001', 'Ya existe un usuario con ese correo.', { existingId: ex[0].id });
        const id = await db.tx(async (q) => {
          const { rows } = await q.query('INSERT INTO users (email, full_name, job_title, status, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [email, fullName, jobTitle, 'INVITED', req.user.sub]);
          const uid = rows[0].id;
          for (const r of roles) await q.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [uid, r]);
          for (const t of teamIds) await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [t, uid]);
          const u = await loadUser(q, uid);
          await audit(q, SVC, req, 'user', uid, 'CREATE', { email, fullName, roles, teamIds });
          await enqueue(q, SVC, 'user.created', userEvent(u), uid);
          await enqueue(q, SVC, 'user.invited', { userId: uid, email, fullName, invitedBy: req.user.name }, uid);
          for (const t of teamIds) await enqueue(q, SVC, 'team.updated', await teamSnapshot(q, t), t);
          return uid;
        });
        res.status(201).json(await loadUser(db, id));
      });
      app.patch('/api/v1/users/:id', requirePerm('admin:users'), async (req, res) => {
        const before = await loadUser(db, req.params.id);
        if (!before) throw notFound('Usuario');
        const fullName = v.str(req.body.fullName, 'fullName', { max: 120 }) ?? before.fullName;
        const jobTitle = req.body.jobTitle !== undefined ? v.str(req.body.jobTitle, 'jobTitle', { max: 80 }) : before.jobTitle;
        const status = v.enum(req.body.status, 'status', ['ACTIVE', 'INACTIVE', 'INVITED'], { def: before.status });
        if (req.params.id === req.user.sub && status === 'INACTIVE') throw badRequest('USR-004', 'No puedes desactivar tu propia cuenta.');
        await db.tx(async (q) => {
          await q.query('UPDATE users SET full_name=$2, job_title=$3, status=$4, updated_at=now(), updated_by=$5, version=version+1 WHERE id=$1', [req.params.id, fullName, jobTitle, status, req.user.sub]);
          if (Array.isArray(req.body.roles)) {
            if (req.params.id === req.user.sub && !req.body.roles.includes('ADMIN') && before.roles.includes('ADMIN')) throw badRequest('USR-005', 'No puedes quitarte el rol de Administrador.');
            await q.query('DELETE FROM user_roles WHERE user_id=$1', [req.params.id]);
            for (const r of req.body.roles) await q.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.params.id, r]);
          }
          const touchedTeams = new Set();
          if (Array.isArray(req.body.teamIds)) {
            for (const t of before.teams) touchedTeams.add(t.id);
            await q.query('DELETE FROM team_members WHERE user_id=$1', [req.params.id]);
            for (const t of req.body.teamIds) { await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [t, req.params.id]); touchedTeams.add(t); }
          }
          const after = await loadUser(q, req.params.id);
          await audit(q, SVC, req, 'user', req.params.id, 'UPDATE', diffObjects(before, after, ['fullName', 'jobTitle', 'status', 'roles']));
          await enqueue(q, SVC, 'user.updated', userEvent(after), after.id);
          if (before.status !== 'INACTIVE' && status === 'INACTIVE') await enqueue(q, SVC, 'user.deactivated', { userId: after.id, teamIds: after.teams.map((t) => t.id) }, after.id);
          if (before.status === 'INACTIVE' && status === 'ACTIVE') await enqueue(q, SVC, 'user.reactivated', { userId: after.id }, after.id);
          for (const t of touchedTeams) await enqueue(q, SVC, 'team.updated', await teamSnapshot(q, t), t);
        });
        res.json(await loadUser(db, req.params.id));
      });
      app.post('/api/v1/users/:id/resend-invite', requirePerm('admin:users'), async (req, res) => {
        const u = await loadUser(db, req.params.id);
        if (!u) throw notFound('Usuario');
        if (u.status !== 'INVITED') throw badRequest('USR-006', 'El usuario ya activó su cuenta.');
        await db.tx(async (q) => enqueue(q, SVC, 'user.invited', { userId: u.id, email: u.email, fullName: u.fullName, invitedBy: req.user.name }, u.id));
        res.json({ ok: true });
      });

      // ---------- Equipos (UC-09) ----------
      app.get('/api/v1/teams', requireUser, async (_req, res) => {
        const { rows } = await db.query(`SELECT t.*, (SELECT full_name FROM users WHERE id = t.leader_id) AS leader_name,
          COALESCE((SELECT json_agg(json_build_object('id', u.id, 'fullName', u.full_name, 'email', u.email)) FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = t.id), '[]'::json) AS members
          FROM teams t ORDER BY t.name`);
        res.json({ items: rows.map((t) => ({ id: t.id, name: t.name, description: t.description, leaderId: t.leader_id, leaderName: t.leader_name, active: t.active, members: t.members })) });
      });
      app.post('/api/v1/teams', requirePerm('admin:users'), async (req, res) => {
        const name = v.str(req.body.name, 'name', { required: true, max: 80 });
        const description = v.str(req.body.description, 'description', { max: 250 });
        const leaderId = v.uuid(req.body.leaderId, 'leaderId');
        const memberIds = Array.isArray(req.body.memberIds) ? req.body.memberIds : [];
        const { rows: ex } = await db.query('SELECT 1 FROM teams WHERE lower(name)=lower($1)', [name]);
        if (ex.length) throw conflict('TEAM-001', 'Ya existe un equipo con ese nombre.');
        const team = await db.tx(async (q) => {
          const { rows } = await q.query('INSERT INTO teams (name, description, leader_id, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [name, description, leaderId, req.user.sub]);
          const id = rows[0].id;
          const all = new Set(memberIds); if (leaderId) all.add(leaderId);
          for (const m of all) await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, m]);
          if (leaderId) await q.query("INSERT INTO user_roles (user_id, role_code) VALUES ($1,'LEADER') ON CONFLICT DO NOTHING", [leaderId]);
          const snap = await teamSnapshot(q, id);
          await audit(q, SVC, req, 'team', id, 'CREATE', snap);
          await enqueue(q, SVC, 'team.updated', snap, id);
          return snap;
        });
        res.status(201).json(team);
      });
      app.patch('/api/v1/teams/:id', requirePerm('admin:users'), async (req, res) => {
        const before = await teamSnapshot(db, req.params.id);
        if (!before) throw notFound('Equipo');
        const snap = await db.tx(async (q) => {
          const name = v.str(req.body.name, 'name', { max: 80 }) ?? before.name;
          const description = req.body.description !== undefined ? v.str(req.body.description, 'description', { max: 250 }) : before.description;
          const active = req.body.active !== undefined ? !!req.body.active : before.active;
          await q.query('UPDATE teams SET name=$2, description=$3, active=$4, updated_at=now(), updated_by=$5 WHERE id=$1', [req.params.id, name, description, active, req.user.sub]);
          const s = await teamSnapshot(q, req.params.id);
          await audit(q, SVC, req, 'team', req.params.id, 'UPDATE', diffObjects(before, s, ['name', 'description', 'active']));
          await enqueue(q, SVC, 'team.updated', s, s.id);
          return s;
        });
        res.json(snap);
      });
      app.put('/api/v1/teams/:id/members', requirePerm('admin:users'), async (req, res) => {
        const before = await teamSnapshot(db, req.params.id);
        if (!before) throw notFound('Equipo');
        const leaderId = v.uuid(req.body.leaderId, 'leaderId');
        const memberIds = new Set(Array.isArray(req.body.memberIds) ? req.body.memberIds : []);
        if (leaderId) memberIds.add(leaderId);
        const snap = await db.tx(async (q) => {
          await q.query('UPDATE teams SET leader_id=$2, updated_at=now(), updated_by=$3 WHERE id=$1', [req.params.id, leaderId, req.user.sub]);
          await q.query('DELETE FROM team_members WHERE team_id=$1', [req.params.id]);
          for (const m of memberIds) await q.query('INSERT INTO team_members (team_id, user_id) VALUES ($1,$2)', [req.params.id, m]);
          if (leaderId) await q.query("INSERT INTO user_roles (user_id, role_code) VALUES ($1,'LEADER') ON CONFLICT DO NOTHING", [leaderId]);
          const s = await teamSnapshot(q, req.params.id);
          await audit(q, SVC, req, 'team', req.params.id, 'MEMBERS', { leader: { from: before.leaderId, to: leaderId }, members: { from: before.memberIds, to: s.memberIds } });
          await enqueue(q, SVC, 'team.updated', s, s.id);
          for (const removed of before.memberIds.filter((x) => !s.memberIds.includes(x))) await enqueue(q, SVC, 'team.member_removed', { teamId: s.id, userId: removed }, s.id);
          for (const added of s.memberIds.filter((x) => !before.memberIds.includes(x))) await enqueue(q, SVC, 'team.member_added', { teamId: s.id, userId: added }, s.id);
          return s;
        });
        res.json(snap);
      });

      // ---------- Roles y permisos (UC-10) ----------
      app.get('/api/v1/permissions', requireUser, (_req, res) => res.json({ items: PERMISSIONS }));
      app.get('/api/v1/roles', requireUser, async (_req, res) => {
        const { rows } = await db.query(`SELECT r.code, r.name, r.is_system, COALESCE((SELECT array_agg(permission ORDER BY permission) FROM role_permissions WHERE role_code = r.code), '{}') AS permissions,
          (SELECT count(*) FROM user_roles WHERE role_code = r.code)::int AS user_count FROM roles r ORDER BY r.is_system DESC, r.name`);
        res.json({ items: rows.map((r) => ({ code: r.code, name: r.name, isSystem: r.is_system, permissions: r.permissions, userCount: r.user_count })) });
      });
      app.post('/api/v1/roles', requirePerm('admin:roles'), async (req, res) => {
        const code = v.str(req.body.code, 'code', { required: true, max: 20 }).toUpperCase().replace(/[^A-Z0-9_]/g, '_');
        const name = v.str(req.body.name, 'name', { required: true, max: 60 });
        const { rows: ex } = await db.query('SELECT 1 FROM roles WHERE code=$1', [code]);
        if (ex.length) throw conflict('ROLE-001', 'Ya existe un rol con ese código.');
        await db.tx(async (q) => {
          await q.query('INSERT INTO roles (code, name, is_system) VALUES ($1,$2,false)', [code, name]);
          for (const p of req.body.permissions || []) if (PERMISSIONS.some((x) => x.code === p)) await q.query('INSERT INTO role_permissions VALUES ($1,$2)', [code, p]);
          await audit(q, SVC, req, 'role', code, 'CREATE', { name, permissions: req.body.permissions });
        });
        res.status(201).json({ code, name });
      });
      app.put('/api/v1/roles/:code/permissions', requirePerm('admin:roles'), async (req, res) => {
        const perms = (req.body.permissions || []).filter((p) => PERMISSIONS.some((x) => x.code === p));
        if (req.params.code === 'ADMIN') throw badRequest('ROLE-002', 'Los permisos del Administrador no se pueden modificar.');
        await db.tx(async (q) => {
          const { rows: before } = await q.query('SELECT permission FROM role_permissions WHERE role_code=$1', [req.params.code]);
          await q.query('DELETE FROM role_permissions WHERE role_code=$1', [req.params.code]);
          for (const p of perms) await q.query('INSERT INTO role_permissions VALUES ($1,$2)', [req.params.code, p]);
          await audit(q, SVC, req, 'role', req.params.code, 'PERMISSIONS', { from: before.map((b) => b.permission), to: perms });
          await enqueue(q, SVC, 'role.updated', { code: req.params.code, permissions: perms }, req.params.code);
        });
        res.json({ code: req.params.code, permissions: perms });
      });
      app.delete('/api/v1/roles/:code', requirePerm('admin:roles'), async (req, res) => {
        const { rows } = await db.query('SELECT is_system FROM roles WHERE code=$1', [req.params.code]);
        if (!rows.length) throw notFound('Rol');
        if (rows[0].is_system) throw badRequest('ROLE-003', 'Los roles de sistema no se eliminan.');
        await db.tx(async (q) => { await q.query('DELETE FROM roles WHERE code=$1', [req.params.code]); await audit(q, SVC, req, 'role', req.params.code, 'DELETE'); });
        res.status(204).end();
      });

      // ---------- Parámetros (UC-11) ----------
      app.get('/api/v1/settings', requireUser, async (_req, res) => res.json(await getSettings()));
      app.put('/api/v1/settings', requirePerm('admin:settings'), async (req, res) => {
        const before = await getSettings();
        const next = { ...before };
        const numeric = { teamExpenseReceiptThreshold: [0, 1e7], maxFileSizeMb: [1, 50], idleTimeoutMinutes: [5, 480], passwordMaxAgeDays: [0, 3650], reopenWindowDays: [0, 90], archiveAfterDays: [7, 3650], occurrenceWindowDays: [7, 60], retentionYearsFinance: [1, 30] };
        for (const [k, [mn, mx]] of Object.entries(numeric)) if (req.body[k] !== undefined) next[k] = v.num(req.body[k], k, { min: mn, max: mx });
        for (const k of ['orgName', 'baseCurrency', 'timezone', 'locale', 'autoProvisionDefaultRole']) if (req.body[k] !== undefined) next[k] = v.str(req.body[k], k, { max: 80 });
        if (req.body.mfaRequiredForAdmins !== undefined) next.mfaRequiredForAdmins = !!req.body.mfaRequiredForAdmins;
        if (Array.isArray(req.body.budgetAlertThresholds)) next.budgetAlertThresholds = req.body.budgetAlertThresholds.map((x) => v.num(x, 'budgetAlertThresholds', { min: 1, max: 200 })).sort((a, b) => a - b);
        await db.tx(async (q) => {
          await q.query("INSERT INTO organization (id, settings) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET settings = $1, updated_at = now()", [JSON.stringify(next)]);
          await audit(q, SVC, req, 'settings', 'org', 'UPDATE', diffObjects(before, next));
          await enqueue(q, SVC, 'settings.updated', next, 'org');
        });
        res.json(next);
      });

      // ---------- Auditoría central (UC-12) ----------
      app.get('/api/v1/audit', requirePerm('admin:audit:read'), async (req, res) => {
        const { limit, offset, next } = pageParams(req, 50, 200);
        const p = [req.query.service || null, req.query.entity || null, req.query.actorId || null, req.query.from || null, req.query.to || null, req.query.q ? `%${req.query.q.toLowerCase()}%` : null, limit, offset];
        const { rows } = await db.query(`SELECT * FROM central_audit WHERE ($1::text IS NULL OR service=$1) AND ($2::text IS NULL OR entity=$2) AND ($3::uuid IS NULL OR actor_id=$3)
          AND ($4::date IS NULL OR at >= $4::date) AND ($5::date IS NULL OR at < ($5::date + 1)) AND ($6::text IS NULL OR lower(coalesce(actor_name,'') || ' ' || coalesce(entity_id,'') || ' ' || action) LIKE $6)
          ORDER BY at DESC LIMIT $7 OFFSET $8`, p);
        res.json({ items: rows.map((r) => ({ id: r.id, service: r.service, entity: r.entity, entityId: r.entity_id, action: r.action, actorId: r.actor_id, actorName: r.actor_name, ip: r.ip, diff: r.diff, at: r.at })), nextCursor: next(rows.length) });
      });

      // ---------- Internos ----------
      app.get('/internal/settings', requireInternal, async (_req, res) => res.json(await getSettings()));
      app.get('/internal/users/:id/claims', requireInternal, async (req, res) => {
        const c = await claims(db, req.params.id);
        if (!c) throw notFound('Usuario');
        res.json(c);
      });
      app.get('/internal/users/:id', requireInternal, async (req, res) => {
        const u = await loadUser(db, req.params.id);
        if (!u) throw notFound('Usuario');
        res.json(u);
      });
      app.get('/internal/users-by-email/:email', requireInternal, async (req, res) => {
        const { rows } = await db.query('SELECT id FROM users WHERE lower(email)=lower($1)', [req.params.email]);
        if (!rows.length) throw notFound('Usuario');
        res.json(await loadUser(db, rows[0].id));
      });
      app.post('/internal/users', requireInternal, async (req, res) => {
        // Aprovisionamiento automático desde SSO.
        const email = v.email(req.body.email, 'email', { required: true });
        const fullName = v.str(req.body.fullName, 'fullName', { max: 120 }) || email.split('@')[0];
        const s = await getSettings();
        const role = req.body.role || s.autoProvisionDefaultRole || 'MEMBER';
        const id = await db.tx(async (q) => {
          const { rows } = await q.query("INSERT INTO users (email, full_name, status) VALUES ($1,$2,'ACTIVE') RETURNING id", [email, fullName]);
          await q.query('INSERT INTO user_roles VALUES ($1,$2) ON CONFLICT DO NOTHING', [rows[0].id, role]);
          const u = await loadUser(q, rows[0].id);
          await audit(q, SVC, { user: null }, 'user', u.id, 'AUTO_PROVISION', { email, provider: req.body.provider });
          await enqueue(q, SVC, 'user.created', userEvent(u), u.id);
          return u.id;
        });
        res.status(201).json(await loadUser(db, id));
      });
      app.get('/internal/teams/:id', requireInternal, async (req, res) => {
        const t = await teamSnapshot(db, req.params.id);
        if (!t) throw notFound('Equipo');
        const { rows } = await db.query("SELECT ur.user_id FROM user_roles ur WHERE ur.role_code='FIN_MANAGER' AND ur.user_id = ANY($1)", [t.memberIds]);
        res.json({ ...t, finManagerIds: rows.map((r) => r.user_id) });
      });
      app.get('/internal/users', requireInternal, async (_req, res) => {
        const { rows } = await db.query("SELECT id, email, full_name, status FROM users WHERE status='ACTIVE'");
        res.json({ items: rows.map((r) => ({ id: r.id, email: r.email, fullName: r.full_name })) });
      });

      // ---------- Eventos consumidos ----------
      await bus.subscribe(['user.activated', 'auth.logged_in', 'audit.recorded'], idempotent(db, async (evt) => {
        const d = evt.data;
        if (evt.type === 'user.activated') {
          await db.tx(async (q) => {
            await q.query("UPDATE users SET status='ACTIVE', updated_at=now() WHERE id=$1 AND status='INVITED'", [d.userId]);
            const u = await loadUser(q, d.userId);
            if (u) await enqueue(q, SVC, 'user.updated', userEvent(u), u.id);
          });
        } else if (evt.type === 'auth.logged_in') {
          await db.query('UPDATE users SET last_login_at=$2 WHERE id=$1', [d.userId, d.at]);
        } else if (evt.type === 'audit.recorded') {
          await db.query('INSERT INTO central_audit (service, entity, entity_id, action, actor_id, actor_name, ip, diff, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
            d.service, d.entity, d.entityId, d.action, d.actorId, d.actorName, d.ip, d.diff ? JSON.stringify(d.diff) : null, d.at,
          ]);
        }
      }));
    },
  });
}

async function seed(db) {
  await db.tx(async (q) => {
    for (const [code, r] of Object.entries(SYSTEM_ROLES)) {
      await q.query('INSERT INTO roles (code, name, is_system) VALUES ($1,$2,true) ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, is_system = true', [code, r.name]);
      const { rows } = await q.query('SELECT count(*)::int AS n FROM role_permissions WHERE role_code=$1', [code]);
      if (code === 'ADMIN' || rows[0].n === 0) {
        for (const p of r.permissions) await q.query('INSERT INTO role_permissions VALUES ($1,$2) ON CONFLICT DO NOTHING', [code, p]);
      }
    }
    await q.query("INSERT INTO organization (id, settings) VALUES (1, $1) ON CONFLICT DO NOTHING", [JSON.stringify(DEFAULT_SETTINGS)]);
    const adminId = env('BOOTSTRAP_ADMIN_ID', '00000000-0000-4000-8000-000000000001');
    const adminEmail = env('BOOTSTRAP_ADMIN_EMAIL', 'admin@teamhub.local').toLowerCase();
    const { rows } = await q.query('SELECT 1 FROM users LIMIT 1');
    if (!rows.length) {
      await q.query("INSERT INTO users (id, email, full_name, job_title, status) VALUES ($1,$2,$3,'Administrador del sistema','ACTIVE')", [adminId, adminEmail, env('BOOTSTRAP_ADMIN_NAME', 'Administrador TeamHub')]);
      await q.query("INSERT INTO user_roles VALUES ($1,'ADMIN')", [adminId]);
      await enqueue(q, SVC, 'user.created', { id: adminId, email: adminEmail, fullName: env('BOOTSTRAP_ADMIN_NAME', 'Administrador TeamHub'), status: 'ACTIVE', roles: ['ADMIN'], teamIds: [] }, adminId);
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
