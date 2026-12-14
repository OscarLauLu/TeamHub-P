// Productivity Service: actividades (recurrentes / a demanda), ocurrencias, pendientes, registro de tiempo,
// hojas de tiempo, proyectos, etiquetas, comentarios, adjuntos e historial.
import { bootService, requireUser, requirePerm, requireInternal, audit, notFound, badRequest, forbidden, conflict, diffObjects, isAdmin, leadsTeam, inTeam, hasPerm, ApiError } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { getSettings, invalidateSettings } from '../../packages/common/client.js';
import { v, todayLocal, addDays, isoWeek, weekRange } from '../../packages/common/util.js';
import { PRIORITIES, STATUSES, applyTransition, eventFor, normalizeRule, expand, nextDates, parseDuration, parseQuickTask, localToUtc } from './logic.js';

const SVC = 'productivity';
const MIGRATIONS = `
CREATE SEQUENCE IF NOT EXISTS act_code_seq START 1;
CREATE TABLE IF NOT EXISTS team_cache (team_id uuid PRIMARY KEY, name varchar(80), leader_id uuid, member_ids uuid[] NOT NULL DEFAULT '{}', active boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, name varchar(100) NOT NULL, color char(7) NOT NULL DEFAULT '#2E75B6',
  status varchar(12) NOT NULL DEFAULT 'ACTIVE', start_date date, end_date date,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid, UNIQUE (team_id, name)
);
CREATE TABLE IF NOT EXISTS tags (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL, name varchar(40) NOT NULL, color char(7) NOT NULL DEFAULT '#7F8C8D', UNIQUE (team_id, name));
CREATE TABLE IF NOT EXISTS activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(12) NOT NULL UNIQUE,
  team_id uuid NOT NULL,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  type varchar(10) NOT NULL CHECK (type IN ('RECURRENT','ON_DEMAND')),
  title varchar(150) NOT NULL,
  description text,
  priority varchar(8) NOT NULL DEFAULT 'MEDIUM',
  status varchar(12) NOT NULL DEFAULT 'PENDING',
  blocked_reason varchar(300), cancel_reason varchar(300),
  owner_id uuid NOT NULL,
  requested_by varchar(120),
  start_date date, end_date date, due_date date,
  recurrence_rule varchar(250), recurrence_paused boolean NOT NULL DEFAULT false, generated_until date,
  estimated_minutes int CHECK (estimated_minutes IS NULL OR estimated_minutes >= 0),
  started_at timestamptz, completed_at timestamptz, archived_at timestamptz, overdue_notified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid, updated_at timestamptz, updated_by uuid, version int NOT NULL DEFAULT 1,
  CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS ix_act_team ON activities (team_id, status, due_date);
CREATE INDEX IF NOT EXISTS ix_act_owner ON activities (owner_id, status);
CREATE TABLE IF NOT EXISTS activity_assignees (activity_id uuid REFERENCES activities(id) ON DELETE CASCADE, user_id uuid NOT NULL, PRIMARY KEY (activity_id, user_id));
CREATE TABLE IF NOT EXISTS activity_tags (activity_id uuid REFERENCES activities(id) ON DELETE CASCADE, tag_id uuid REFERENCES tags(id) ON DELETE CASCADE, PRIMARY KEY (activity_id, tag_id));
CREATE TABLE IF NOT EXISTS activity_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id uuid NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  scheduled_date date NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'PENDING',
  started_at timestamptz, completed_at timestamptz, completed_by uuid,
  skipped_reason varchar(300), blocked_reason varchar(300), overdue_notified_at timestamptz,
  UNIQUE (activity_id, scheduled_date)
);
CREATE INDEX IF NOT EXISTS ix_occ_date ON activity_occurrences (scheduled_date, status);
CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignee_id uuid NOT NULL,
  activity_id uuid REFERENCES activities(id) ON DELETE SET NULL,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  title varchar(150) NOT NULL, notes text,
  due_at timestamptz, has_time boolean NOT NULL DEFAULT false,
  reminder_at timestamptz, reminder_sent_at timestamptz, due_soon_sent_at timestamptz,
  priority varchar(8) NOT NULL DEFAULT 'MEDIUM',
  status varchar(6) NOT NULL DEFAULT 'TODO',
  sort_order int NOT NULL DEFAULT 0,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_tasks_assignee ON tasks (assignee_id, status, due_at);
CREATE TABLE IF NOT EXISTS subtasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, title varchar(150) NOT NULL, done boolean NOT NULL DEFAULT false, sort_order int NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL, activity_id uuid NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  occurrence_id uuid REFERENCES activity_occurrences(id) ON DELETE SET NULL,
  work_date date NOT NULL, minutes int NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note varchar(300), source varchar(8) NOT NULL DEFAULT 'MANUAL',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_time_user ON time_entries (user_id, work_date);
CREATE TABLE IF NOT EXISTS timesheets (
  user_id uuid NOT NULL, iso_week char(8) NOT NULL, status varchar(10) NOT NULL DEFAULT 'OPEN',
  submitted_at timestamptz, decided_by uuid, decided_at timestamptz, comment varchar(300),
  PRIMARY KEY (user_id, iso_week)
);
CREATE TABLE IF NOT EXISTS comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entity_type varchar(10) NOT NULL, entity_id uuid NOT NULL,
  author_id uuid NOT NULL, author_name varchar(120), body text NOT NULL, mentions uuid[] NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_comments_entity ON comments (entity_type, entity_id, created_at);
CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), activity_id uuid NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  file_id uuid NOT NULL, name varchar(200) NOT NULL, size_bytes int, mime_type varchar(80), uploaded_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS activity_history (
  id bigserial PRIMARY KEY, activity_id uuid NOT NULL, actor_id uuid, actor_name varchar(120), action varchar(30) NOT NULL, changes jsonb, at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_hist_act ON activity_history (activity_id, at);
`;

const OPEN = ['PENDING', 'IN_PROGRESS', 'BLOCKED'];

export async function start() {
  return bootService({
    name: SVC, schema: 'prod', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      // ================= helpers =================
      const ACT_SELECT = `SELECT a.*, p.name AS project_name, p.color AS project_color, tc.leader_id AS team_leader_id, tc.name AS team_name,
        COALESCE((SELECT array_agg(user_id) FROM activity_assignees WHERE activity_id=a.id), '{}') AS assignee_ids,
        COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color)) FROM activity_tags at JOIN tags t ON t.id=at.tag_id WHERE at.activity_id=a.id), '[]'::json) AS tags,
        (SELECT min(scheduled_date) FROM activity_occurrences o WHERE o.activity_id=a.id AND o.status IN ('PENDING','IN_PROGRESS','BLOCKED')) AS next_occurrence,
        (SELECT COALESCE(sum(minutes),0) FROM time_entries te WHERE te.activity_id=a.id)::int AS logged_minutes
        FROM activities a LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN team_cache tc ON tc.team_id=a.team_id`;
      const mapAct = (r) => r && ({
        id: r.id, code: r.code, teamId: r.team_id, teamName: r.team_name, teamLeaderId: r.team_leader_id, projectId: r.project_id, projectName: r.project_name, projectColor: r.project_color,
        type: r.type, title: r.title, description: r.description, priority: r.priority, status: r.status, blockedReason: r.blocked_reason, cancelReason: r.cancel_reason,
        ownerId: r.owner_id, assigneeIds: r.assignee_ids || [], tags: r.tags || [], requestedBy: r.requested_by,
        startDate: r.start_date, endDate: r.end_date, dueDate: r.due_date, recurrenceRule: r.recurrence_rule, recurrencePaused: r.recurrence_paused,
        nextOccurrence: r.next_occurrence, estimatedMinutes: r.estimated_minutes, loggedMinutes: r.logged_minutes,
        startedAt: r.started_at, completedAt: r.completed_at, archivedAt: r.archived_at, createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at, version: r.version,
      });
      const getAct = async (q, id) => mapAct((await q.query(`${ACT_SELECT} WHERE a.id=$1`, [id])).rows[0]);
      const canRead = (u, a) => hasPerm(u, 'productivity:read:all') || inTeam(u, a.teamId) || a.ownerId === u.sub || a.assigneeIds.includes(u.sub);
      const canEdit = (u, a) => a.ownerId === u.sub || a.assigneeIds.includes(u.sub) || leadsTeam(u, a.teamId);
      const canManage = (u, a) => leadsTeam(u, a.teamId) && hasPerm(u, 'productivity:activity:manage');
      async function loadReadable(req, id) {
        const a = await getAct(db, v.uuid(id, 'id', { required: true }));
        if (!a || !canRead(req.user, a)) throw notFound('Actividad');
        return a;
      }
      async function history(q, req, activityId, action, changes) {
        await q.query('INSERT INTO activity_history (activity_id, actor_id, actor_name, action, changes) VALUES ($1,$2,$3,$4,$5)', [activityId, req.user?.sub || null, req.user?.name || 'Sistema', action, changes ? JSON.stringify(changes) : null]);
      }
      const occSnapshot = (o, a) => ({ id: o.id, activityId: a.id, code: a.code, title: a.title, teamId: a.teamId, ownerId: a.ownerId, assigneeIds: a.assigneeIds, projectId: a.projectId, priority: a.priority, scheduledDate: o.scheduled_date, status: o.status, completedAt: o.completed_at, estimatedMinutes: a.estimatedMinutes });
      async function publishActivity(q, type, id) {
        const a = await getAct(q, id);
        if (a) await enqueue(q, SVC, type, { ...a, description: undefined }, id);
        return a;
      }
      async function generateOccurrences(q, a, s) {
        if (a.type !== 'RECURRENT' || a.recurrencePaused || a.status === 'CANCELLED' || a.archivedAt) return 0;
        const today = todayLocal();
        const from = a.startDate > today ? a.startDate : today;
        const to = addDays(today, s.occurrenceWindowDays || 14);
        const dates = expand(a.recurrenceRule, a.startDate, from, to, a.endDate);
        let n = 0;
        for (const d of dates) {
          const { rows } = await q.query('INSERT INTO activity_occurrences (activity_id, scheduled_date) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING *', [a.id, d]);
          if (rows[0]) { n++; await enqueue(q, SVC, 'occurrence.upserted', occSnapshot(rows[0], a), rows[0].id); }
        }
        await q.query('UPDATE activities SET generated_until=$2 WHERE id=$1', [a.id, to]);
        return n;
      }
      async function dropFutureOccurrences(q, a) {
        const { rows } = await q.query("DELETE FROM activity_occurrences WHERE activity_id=$1 AND scheduled_date > $2 AND status='PENDING' RETURNING id", [a.id, todayLocal()]);
        for (const r of rows) await enqueue(q, SVC, 'occurrence.deleted', { id: r.id, activityId: a.id }, r.id);
      }

      function readActivityBody(b, cur = {}) {
        const type = v.enum(b.type ?? cur.type, 'type', ['RECURRENT', 'ON_DEMAND'], { required: true });
        const out = {
          type,
          title: v.str(b.title ?? cur.title, 'title', { required: true, max: 150 }),
          description: b.description !== undefined ? v.str(b.description, 'description', { max: 20000 }) : cur.description ?? null,
          priority: v.enum(b.priority ?? cur.priority, 'priority', PRIORITIES, { def: 'MEDIUM' }),
          teamId: v.uuid(b.teamId ?? cur.teamId, 'teamId', { required: true }),
          projectId: b.projectId !== undefined ? v.uuid(b.projectId, 'projectId') : cur.projectId ?? null,
          ownerId: v.uuid(b.ownerId ?? cur.ownerId, 'ownerId', { required: true }),
          assigneeIds: Array.isArray(b.assigneeIds) ? b.assigneeIds.filter(Boolean) : cur.assigneeIds || [],
          tagIds: Array.isArray(b.tagIds) ? b.tagIds : cur.tags?.map((t) => t.id) || [],
          requestedBy: b.requestedBy !== undefined ? v.str(b.requestedBy, 'requestedBy', { max: 120 }) : cur.requestedBy ?? null,
          estimatedMinutes: b.estimatedMinutes !== undefined ? v.num(b.estimatedMinutes, 'estimatedMinutes', { min: 0, max: 100000 }) : cur.estimatedMinutes ?? null,
          startDate: v.date(b.startDate !== undefined ? b.startDate : cur.startDate, 'startDate'),
          endDate: v.date(b.endDate !== undefined ? b.endDate : cur.endDate, 'endDate'),
          recurrenceRule: b.recurrenceRule !== undefined ? b.recurrenceRule : cur.recurrenceRule,
        };
        if (out.startDate && out.endDate && out.endDate < out.startDate) throw badRequest('ACT-001', 'La fecha de fin debe ser igual o posterior a la de inicio.', { field: 'endDate' });
        if (type === 'RECURRENT') {
          if (!out.startDate) out.startDate = todayLocal();
          out.recurrenceRule = normalizeRule(out.recurrenceRule, out.startDate, out.endDate);
          out.dueDate = null;
        } else {
          out.recurrenceRule = null;
          out.dueDate = out.endDate || v.date(b.dueDate ?? cur.dueDate, 'dueDate');
        }
        return out;
      }

      // ================= Actividades =================
      app.get('/api/v1/activities', requirePerm('productivity:activity:read'), async (req, res) => {
        const u = req.user;
        const p = [];
        const where = [req.query.archived === 'true' ? 'a.archived_at IS NOT NULL' : 'a.archived_at IS NULL'];
        const add = (cond, val) => { p.push(val); where.push(cond.replace(/\$\?/g, `$${p.length}`)); };
        if (!hasPerm(u, 'productivity:read:all')) {
          p.push(u.teams || []); p.push(u.sub);
          where.push(`(a.team_id = ANY($${p.length - 1}) OR a.owner_id = $${p.length} OR EXISTS (SELECT 1 FROM activity_assignees x WHERE x.activity_id=a.id AND x.user_id=$${p.length}))`);
        }
        if (req.query.teamId) add('a.team_id = $?', req.query.teamId);
        if (req.query.ownerId) add('(a.owner_id = $? OR EXISTS (SELECT 1 FROM activity_assignees x WHERE x.activity_id=a.id AND x.user_id=$?))', req.query.ownerId);
        if (req.query.projectId) add('a.project_id = $?', req.query.projectId);
        if (req.query.type) add('a.type = $?', req.query.type);
        if (req.query.priority) add('a.priority = $?', req.query.priority);
        if (req.query.status) add('a.status = ANY($?)', String(req.query.status).split(','));
        if (req.query.tag) add('EXISTS (SELECT 1 FROM activity_tags x WHERE x.activity_id=a.id AND x.tag_id=$?)', req.query.tag);
        if (req.query.q) add('(lower(a.title) LIKE $? OR lower(a.code) LIKE $?)', `%${String(req.query.q).toLowerCase()}%`);
        if (req.query.overdue === 'true') {
          p.push(todayLocal());
          where.push(`((a.type='ON_DEMAND' AND a.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND a.due_date < $${p.length}) OR (a.type='RECURRENT' AND EXISTS (SELECT 1 FROM activity_occurrences o WHERE o.activity_id=a.id AND o.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND o.scheduled_date < $${p.length})))`);
        }
        if (req.query.from) add('COALESCE(a.due_date, a.start_date, a.created_at::date) >= $?', req.query.from);
        if (req.query.to) add('COALESCE(a.due_date, a.start_date, a.created_at::date) <= $?', req.query.to);
        const sort = { due: 'a.due_date NULLS LAST', priority: "array_position(ARRAY['CRITICAL','HIGH','MEDIUM','LOW']::varchar[], a.priority)", created: 'a.created_at DESC', code: 'a.code DESC', title: 'a.title' }[req.query.sort] || 'a.updated_at DESC NULLS LAST, a.created_at DESC';
        const { rows } = await db.query(`${ACT_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${sort} LIMIT 1000`, p);
        res.json({ items: rows.map(mapAct) });
      });

      app.get('/api/v1/activities/preview-recurrence', requireUser, (req, res) => {
        const start = v.date(req.query.startDate, 'startDate') || todayLocal();
        const rule = normalizeRule(req.query.rule, start, v.date(req.query.endDate, 'endDate'));
        res.json({ dates: nextDates(rule, start, 5, v.date(req.query.endDate, 'endDate')) });
      });

      app.post('/api/v1/activities', requirePerm('productivity:activity:write'), async (req, res) => {
        const b = readActivityBody({ ownerId: req.user.sub, ...req.body });
        if (!inTeam(req.user, b.teamId)) throw forbidden('Solo puedes crear actividades en tus equipos.');
        const s = await getSettings();
        const id = await db.tx(async (q) => {
          const { rows: seq } = await q.query("SELECT nextval('act_code_seq') AS n");
          const code = `ACT-${String(seq[0].n).padStart(4, '0')}`;
          const { rows } = await q.query(`INSERT INTO activities (code, team_id, project_id, type, title, description, priority, owner_id, requested_by, start_date, end_date, due_date, recurrence_rule, estimated_minutes, created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
          [code, b.teamId, b.projectId, b.type, b.title, b.description, b.priority, b.ownerId, b.requestedBy, b.startDate, b.endDate, b.dueDate, b.recurrenceRule, b.estimatedMinutes, req.user.sub]);
          const aid = rows[0].id;
          for (const uid of new Set(b.assigneeIds)) if (uid !== b.ownerId) await q.query('INSERT INTO activity_assignees VALUES ($1,$2) ON CONFLICT DO NOTHING', [aid, uid]);
          for (const t of b.tagIds) await q.query('INSERT INTO activity_tags VALUES ($1,$2) ON CONFLICT DO NOTHING', [aid, t]);
          const a = await getAct(q, aid);
          await generateOccurrences(q, a, s);
          await history(q, req, aid, 'CREATE', { title: b.title, type: b.type });
          await audit(q, SVC, req, 'activity', aid, 'CREATE', { code, title: b.title });
          await publishActivity(q, 'activity.created', aid);
          const notify = new Set([b.ownerId, ...b.assigneeIds]); notify.delete(req.user.sub);
          if (notify.size) await enqueue(q, SVC, 'activity.assigned', { activityId: aid, code, title: b.title, userIds: [...notify], by: req.user.name }, aid);
          return aid;
        });
        res.status(201).json(await getAct(db, id));
      });

      app.get('/api/v1/activities/:id', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        res.json({ ...a, permissions: { edit: canEdit(req.user, a), manage: canManage(req.user, a) } });
      });

      app.patch('/api/v1/activities/:id', requirePerm('productivity:activity:write'), async (req, res) => {
        const cur = await loadReadable(req, req.params.id);
        if (!canEdit(req.user, cur)) throw forbidden();
        if (req.body.version && Number(req.body.version) !== cur.version) throw conflict('GEN-409', 'La actividad fue modificada por otra persona. Recarga para ver los cambios.');
        if (req.body.ownerId && req.body.ownerId !== cur.ownerId && !canManage(req.user, cur) && cur.ownerId !== req.user.sub) throw forbidden('Solo el líder puede reasignar actividades de otros.');
        if (req.body.teamId && req.body.teamId !== cur.teamId && !isAdmin(req.user)) throw forbidden('No puedes cambiar el equipo de la actividad.');
        const b = readActivityBody(req.body, cur);
        const s = await getSettings();
        await db.tx(async (q) => {
          await q.query(`UPDATE activities SET project_id=$2, title=$3, description=$4, priority=$5, owner_id=$6, requested_by=$7, start_date=$8, end_date=$9, due_date=$10::date,
            recurrence_rule=$11, estimated_minutes=$12, updated_at=now(), updated_by=$13, version=version+1, overdue_notified_at = CASE WHEN due_date IS DISTINCT FROM $10::date THEN NULL ELSE overdue_notified_at END WHERE id=$1`,
          [cur.id, b.projectId, b.title, b.description, b.priority, b.ownerId, b.requestedBy, b.startDate, b.endDate, b.dueDate, b.recurrenceRule, b.estimatedMinutes, req.user.sub]);
          if (Array.isArray(req.body.assigneeIds)) {
            await q.query('DELETE FROM activity_assignees WHERE activity_id=$1', [cur.id]);
            for (const uid of new Set(b.assigneeIds)) if (uid !== b.ownerId) await q.query('INSERT INTO activity_assignees VALUES ($1,$2)', [cur.id, uid]);
          }
          if (Array.isArray(req.body.tagIds)) {
            await q.query('DELETE FROM activity_tags WHERE activity_id=$1', [cur.id]);
            for (const t of b.tagIds) await q.query('INSERT INTO activity_tags VALUES ($1,$2) ON CONFLICT DO NOTHING', [cur.id, t]);
          }
          const after = await getAct(q, cur.id);
          if (cur.type === 'RECURRENT' && (cur.recurrenceRule !== after.recurrenceRule || cur.startDate !== after.startDate || cur.endDate !== after.endDate)) {
            await dropFutureOccurrences(q, after);
            await generateOccurrences(q, after, s);
          } else if (cur.type === 'RECURRENT') {
            // Propaga cambios de título/responsable a las ocurrencias abiertas para las proyecciones.
            const { rows: occs } = await q.query("SELECT * FROM activity_occurrences WHERE activity_id=$1 AND status IN ('PENDING','IN_PROGRESS','BLOCKED')", [cur.id]);
            for (const o of occs) await enqueue(q, SVC, 'occurrence.upserted', occSnapshot(o, after), o.id);
          }
          const changes = diffObjects(cur, after, ['title', 'description', 'priority', 'ownerId', 'assigneeIds', 'projectId', 'startDate', 'endDate', 'dueDate', 'recurrenceRule', 'estimatedMinutes', 'requestedBy']);
          if (changes.tags === undefined && JSON.stringify(cur.tags.map((t) => t.id).sort()) !== JSON.stringify(after.tags.map((t) => t.id).sort())) changes.tags = { from: cur.tags.map((t) => t.name), to: after.tags.map((t) => t.name) };
          if (Object.keys(changes).length) {
            await history(q, req, cur.id, changes.ownerId ? 'REASSIGN' : 'UPDATE', changes);
            await audit(q, SVC, req, 'activity', cur.id, 'UPDATE', changes);
          }
          await publishActivity(q, 'activity.updated', cur.id);
          const newly = [after.ownerId, ...after.assigneeIds].filter((x) => x !== req.user.sub && x !== cur.ownerId && !cur.assigneeIds.includes(x));
          if (newly.length) await enqueue(q, SVC, 'activity.assigned', { activityId: cur.id, code: cur.code, title: after.title, userIds: newly, by: req.user.name }, cur.id);
        });
        res.json(await getAct(db, cur.id));
      });

      // Cambio de estado (UC-19). Acepta {event, reason} o {to, reason} (arrastre Kanban).
      app.post('/api/v1/activities/:id/transitions', requirePerm('productivity:activity:write'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const event = req.body.event || eventFor(a.status, req.body.to);
        if (!event) throw conflict('ACT-002', `No se puede pasar de “${a.status}” a “${req.body.to}”.`);
        if (a.type === 'RECURRENT' && event !== 'cancel') throw badRequest('ACT-006', 'En actividades recurrentes el estado se gestiona por ocurrencia.');
        if (event === 'cancel' && !canManage(req.user, a)) throw forbidden('Solo el líder o el administrador puede cancelar (RN-05).');
        if (!canEdit(req.user, a)) throw forbidden();
        if (event === 'reopen' && !leadsTeam(req.user, a.teamId)) {
          const s = await getSettings();
          if (a.completedAt && Date.now() - new Date(a.completedAt).getTime() > s.reopenWindowDays * 86400000) throw forbidden(`Solo el líder puede reabrir después de ${s.reopenWindowDays} días (RN-06).`);
        }
        const to = applyTransition(a.status, event, { reason: req.body.reason });
        await db.tx(async (q) => {
          await q.query(`UPDATE activities SET status=$2::text, updated_at=now(), updated_by=$3, version=version+1,
            started_at = CASE WHEN $2::text='IN_PROGRESS' AND started_at IS NULL THEN now() ELSE started_at END,
            completed_at = CASE WHEN $2::text='DONE' THEN now() WHEN $2::text='IN_PROGRESS' THEN NULL ELSE completed_at END,
            blocked_reason = CASE WHEN $2::text='BLOCKED' THEN $4::text ELSE NULL END,
            cancel_reason = CASE WHEN $2::text='CANCELLED' THEN $4::text ELSE cancel_reason END WHERE id=$1`, [a.id, to, req.user.sub, req.body.reason || null]);
          if (to === 'CANCELLED' && a.type === 'RECURRENT') await dropFutureOccurrences(q, a);
          await history(q, req, a.id, 'STATUS', { status: { from: a.status, to }, reason: req.body.reason || undefined });
          await audit(q, SVC, req, 'activity', a.id, 'STATUS', { from: a.status, to, reason: req.body.reason });
          const after = await publishActivity(q, 'activity.status_changed', a.id);
          if (to === 'BLOCKED' && after.teamLeaderId && after.teamLeaderId !== req.user.sub) await enqueue(q, SVC, 'activity.blocked', { activityId: a.id, code: a.code, title: a.title, reason: req.body.reason, leaderId: after.teamLeaderId, by: req.user.name }, a.id);
        });
        res.json(await getAct(db, a.id));
      });

      app.post('/api/v1/activities/:id/assignees', requirePerm('productivity:activity:manage'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        if (!canManage(req.user, a)) throw forbidden();
        req.body = { ownerId: req.body.ownerId || a.ownerId, assigneeIds: req.body.assigneeIds ?? a.assigneeIds };
        const ownerId = v.uuid(req.body.ownerId, 'ownerId', { required: true });
        await db.tx(async (q) => {
          await q.query('UPDATE activities SET owner_id=$2, updated_at=now(), updated_by=$3, version=version+1 WHERE id=$1', [a.id, ownerId, req.user.sub]);
          await q.query('DELETE FROM activity_assignees WHERE activity_id=$1', [a.id]);
          for (const uid of new Set(req.body.assigneeIds)) if (uid !== ownerId) await q.query('INSERT INTO activity_assignees VALUES ($1,$2)', [a.id, uid]);
          await history(q, req, a.id, 'REASSIGN', { ownerId: { from: a.ownerId, to: ownerId } });
          await audit(q, SVC, req, 'activity', a.id, 'REASSIGN', { from: a.ownerId, to: ownerId });
          const after = await publishActivity(q, 'activity.updated', a.id);
          if (a.type === 'RECURRENT') {
            const { rows: occs } = await q.query("SELECT * FROM activity_occurrences WHERE activity_id=$1 AND status IN ('PENDING','IN_PROGRESS','BLOCKED')", [a.id]);
            for (const o of occs) await enqueue(q, SVC, 'occurrence.upserted', occSnapshot(o, after), o.id);
          }
          if (ownerId !== req.user.sub) await enqueue(q, SVC, 'activity.assigned', { activityId: a.id, code: a.code, title: a.title, userIds: [ownerId], by: req.user.name }, a.id);
        });
        res.json(await getAct(db, a.id));
      });

      for (const action of ['pause', 'resume']) {
        app.post(`/api/v1/activities/:id/${action}`, requirePerm('productivity:activity:write'), async (req, res) => {
          const a = await loadReadable(req, req.params.id);
          if (!canEdit(req.user, a)) throw forbidden();
          if (a.type !== 'RECURRENT') throw badRequest('ACT-007', 'Solo las actividades recurrentes se pueden pausar.');
          const s = await getSettings();
          await db.tx(async (q) => {
            await q.query('UPDATE activities SET recurrence_paused=$2, updated_at=now(), version=version+1 WHERE id=$1', [a.id, action === 'pause']);
            const after = await getAct(q, a.id);
            if (action === 'pause') await dropFutureOccurrences(q, after); else await generateOccurrences(q, after, s);
            await history(q, req, a.id, action === 'pause' ? 'PAUSE' : 'RESUME', null);
            await publishActivity(q, 'activity.updated', a.id);
          });
          res.json(await getAct(db, a.id));
        });
      }

      app.post('/api/v1/activities/:id/archive', requirePerm('productivity:activity:manage'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        if (!canManage(req.user, a)) throw forbidden();
        if (!['DONE', 'CANCELLED'].includes(a.status) && a.type !== 'RECURRENT') throw badRequest('ACT-008', 'Solo se archivan actividades completadas o canceladas.');
        await db.tx(async (q) => {
          await q.query('UPDATE activities SET archived_at = CASE WHEN archived_at IS NULL THEN now() ELSE NULL END, updated_at=now() WHERE id=$1', [a.id]);
          if (a.type === 'RECURRENT') await dropFutureOccurrences(q, a);
          await history(q, req, a.id, a.archivedAt ? 'UNARCHIVE' : 'ARCHIVE', null);
          await audit(q, SVC, req, 'activity', a.id, a.archivedAt ? 'UNARCHIVE' : 'ARCHIVE');
          await publishActivity(q, 'activity.updated', a.id);
        });
        res.json(await getAct(db, a.id));
      });

      app.get('/api/v1/activities/:id/occurrences', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const from = v.date(req.query.from, 'from') || addDays(todayLocal(), -30);
        const to = v.date(req.query.to, 'to') || addDays(todayLocal(), 30);
        const { rows } = await db.query('SELECT * FROM activity_occurrences WHERE activity_id=$1 AND scheduled_date BETWEEN $2 AND $3 ORDER BY scheduled_date', [a.id, from, to]);
        res.json({ items: rows.map((o) => ({ id: o.id, scheduledDate: o.scheduled_date, status: o.status, completedAt: o.completed_at, skippedReason: o.skipped_reason, blockedReason: o.blocked_reason, onTime: o.status === 'DONE' ? todayLocalOf(o.completed_at) <= o.scheduled_date : null })) });
      });
      const todayLocalOf = (ts) => (ts ? todayLocal(new Date(ts)) : null);

      app.post('/api/v1/occurrences/:id/transitions', requirePerm('productivity:activity:write'), async (req, res) => {
        const { rows } = await db.query('SELECT * FROM activity_occurrences WHERE id=$1', [v.uuid(req.params.id, 'id', { required: true })]);
        const o = rows[0];
        if (!o) throw notFound('Ocurrencia');
        const a = await loadReadable(req, o.activity_id);
        if (!canEdit(req.user, a)) throw forbidden();
        let event = req.body.event || eventFor(o.status, req.body.to);
        if (event === 'skip') event = 'cancel';
        if (!event) throw conflict('ACT-002', 'Transición no permitida.');
        const to = applyTransition(o.status, event, { reason: req.body.reason });
        await db.tx(async (q) => {
          const { rows: up } = await q.query(`UPDATE activity_occurrences SET status=$2::text,
            started_at = CASE WHEN $2::text='IN_PROGRESS' AND started_at IS NULL THEN now() ELSE started_at END,
            completed_at = CASE WHEN $2::text='DONE' THEN now() WHEN $2::text='IN_PROGRESS' THEN NULL ELSE completed_at END,
            completed_by = CASE WHEN $2::text='DONE' THEN $3::uuid ELSE completed_by END,
            skipped_reason = CASE WHEN $2::text='CANCELLED' THEN $4::text ELSE skipped_reason END,
            blocked_reason = CASE WHEN $2::text='BLOCKED' THEN $4::text ELSE NULL END WHERE id=$1 RETURNING *`, [o.id, to, req.user.sub, req.body.reason || null]);
          await history(q, req, a.id, 'OCCURRENCE', { date: o.scheduled_date, status: { from: o.status, to }, reason: req.body.reason || undefined });
          await enqueue(q, SVC, 'occurrence.upserted', occSnapshot(up[0], a), o.id);
          if (to === 'BLOCKED' && a.teamLeaderId && a.teamLeaderId !== req.user.sub) await enqueue(q, SVC, 'activity.blocked', { activityId: a.id, code: a.code, title: `${a.title} (${o.scheduled_date})`, reason: req.body.reason, leaderId: a.teamLeaderId, by: req.user.name }, a.id);
        });
        res.json({ ok: true, status: to });
      });

      // Vista de trabajo unificada para Kanban/Calendario: actividades a demanda + ocurrencias de recurrentes.
      app.get('/api/v1/work-items', requirePerm('productivity:activity:read'), async (req, res) => {
        const u = req.user;
        const today = todayLocal();
        const from = v.date(req.query.from, 'from') || addDays(today, -14);
        const to = v.date(req.query.to, 'to') || addDays(today, 14);
        const p = [from, to];
        const cond = [];
        if (!hasPerm(u, 'productivity:read:all')) { p.push(u.teams || []); p.push(u.sub); cond.push(`(a.team_id = ANY($${p.length - 1}) OR a.owner_id=$${p.length})`); }
        const add = (sql, val) => { p.push(val); cond.push(sql.replace(/\$\?/g, `$${p.length}`)); };
        if (req.query.teamId) add('a.team_id = $?', req.query.teamId);
        if (req.query.ownerId) add('(a.owner_id = $? OR EXISTS (SELECT 1 FROM activity_assignees x WHERE x.activity_id=a.id AND x.user_id=$?))', req.query.ownerId);
        if (req.query.projectId) add('a.project_id = $?', req.query.projectId);
        if (req.query.priority) add('a.priority = $?', req.query.priority);
        if (req.query.type) add('a.type = $?', req.query.type);
        if (req.query.tag) add('EXISTS (SELECT 1 FROM activity_tags x WHERE x.activity_id=a.id AND x.tag_id=$?)', req.query.tag);
        if (req.query.q) add('(lower(a.title) LIKE $? OR lower(a.code) LIKE $?)', `%${String(req.query.q).toLowerCase()}%`);
        const extra = cond.length ? ' AND ' + cond.join(' AND ') : '';
        const { rows: od } = await db.query(`${ACT_SELECT} WHERE a.archived_at IS NULL AND a.type='ON_DEMAND'
          AND (a.status IN ('PENDING','IN_PROGRESS','BLOCKED') OR COALESCE(a.completed_at, a.updated_at, a.created_at)::date >= $1) AND (a.due_date IS NULL OR a.due_date <= $2 OR a.status IN ('PENDING','IN_PROGRESS','BLOCKED'))${extra}`, p);
        const { rows: oc } = await db.query(`SELECT o.id AS occ_id, o.scheduled_date, o.status AS occ_status, o.completed_at AS occ_completed_at, o.skipped_reason, o.blocked_reason AS occ_blocked, x.* FROM activity_occurrences o
          JOIN (${ACT_SELECT} WHERE a.archived_at IS NULL${extra}) x ON x.id = o.activity_id
          WHERE (o.scheduled_date BETWEEN $1 AND $2) OR (o.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND o.scheduled_date < $1)`, p);
        const items = [
          ...od.map((r) => { const a = mapAct(r); return { kind: 'activity', id: a.id, activityId: a.id, code: a.code, title: a.title, status: a.status, priority: a.priority, ownerId: a.ownerId, assigneeIds: a.assigneeIds, teamId: a.teamId, projectId: a.projectId, projectName: a.projectName, projectColor: a.projectColor, tags: a.tags, date: a.dueDate, type: a.type, blockedReason: a.blockedReason, estimatedMinutes: a.estimatedMinutes, loggedMinutes: a.loggedMinutes }; }),
          ...oc.map((r) => { const a = mapAct(r); return { kind: 'occurrence', id: r.occ_id, activityId: a.id, code: a.code, title: a.title, status: r.occ_status, priority: a.priority, ownerId: a.ownerId, assigneeIds: a.assigneeIds, teamId: a.teamId, projectId: a.projectId, projectName: a.projectName, projectColor: a.projectColor, tags: a.tags, date: r.scheduled_date, type: a.type, blockedReason: r.occ_blocked, estimatedMinutes: a.estimatedMinutes }; }),
        ].sort((x, y) => String(x.date || '9999').localeCompare(String(y.date || '9999')));
        res.json({ items, today });
      });

      app.get('/api/v1/activities/:id/history', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const { rows } = await db.query('SELECT * FROM activity_history WHERE activity_id=$1 ORDER BY at DESC LIMIT 200', [a.id]);
        res.json({ items: rows.map((h) => ({ id: h.id, actorId: h.actor_id, actorName: h.actor_name, action: h.action, changes: h.changes, at: h.at })) });
      });

      // ---------- Comentarios (UC-20) ----------
      app.get('/api/v1/activities/:id/comments', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const { rows } = await db.query("SELECT * FROM comments WHERE entity_type='ACTIVITY' AND entity_id=$1 ORDER BY created_at", [a.id]);
        res.json({ items: rows.map((c) => ({ id: c.id, authorId: c.author_id, authorName: c.author_name, body: c.body, mentions: c.mentions, createdAt: c.created_at })) });
      });
      app.post('/api/v1/activities/:id/comments', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const body = v.str(req.body.body, 'body', { required: true, max: 5000 });
        const mentions = (Array.isArray(req.body.mentions) ? req.body.mentions : []).filter((x) => /^[0-9a-f-]{36}$/i.test(x));
        const c = await db.tx(async (q) => {
          const { rows } = await q.query("INSERT INTO comments (entity_type, entity_id, author_id, author_name, body, mentions) VALUES ('ACTIVITY',$1,$2,$3,$4,$5) RETURNING *", [a.id, req.user.sub, req.user.name, body, mentions]);
          await history(q, req, a.id, 'COMMENT', null);
          const watchers = new Set([a.ownerId, ...a.assigneeIds]); watchers.delete(req.user.sub); for (const m of mentions) watchers.delete(m);
          await enqueue(q, SVC, 'comment.created', { activityId: a.id, code: a.code, title: a.title, commentId: rows[0].id, authorId: req.user.sub, authorName: req.user.name, excerpt: body.slice(0, 140), mentions: mentions.filter((m) => m !== req.user.sub), watchers: [...watchers] }, a.id);
          return rows[0];
        });
        res.status(201).json({ id: c.id, authorId: c.author_id, authorName: c.author_name, body: c.body, mentions: c.mentions, createdAt: c.created_at });
      });
      app.delete('/api/v1/activities/:id/comments/:cid', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const { rowCount } = await db.query("DELETE FROM comments WHERE id=$1 AND entity_id=$2 AND (author_id=$3 OR $4)", [req.params.cid, a.id, req.user.sub, leadsTeam(req.user, a.teamId)]);
        if (!rowCount) throw forbidden();
        res.status(204).end();
      });

      // ---------- Adjuntos ----------
      app.get('/api/v1/activities/:id/attachments', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const { rows } = await db.query('SELECT * FROM attachments WHERE activity_id=$1 ORDER BY created_at', [a.id]);
        res.json({ items: rows.map((r) => ({ id: r.id, fileId: r.file_id, name: r.name, sizeBytes: r.size_bytes, mimeType: r.mime_type, uploadedBy: r.uploaded_by, createdAt: r.created_at })) });
      });
      app.post('/api/v1/activities/:id/attachments', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        const fileId = v.uuid(req.body.fileId, 'fileId', { required: true });
        const r = await db.tx(async (q) => {
          const { rows } = await q.query('INSERT INTO attachments (activity_id, file_id, name, size_bytes, mime_type, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [a.id, fileId, v.str(req.body.name, 'name', { required: true, max: 200 }), req.body.sizeBytes || null, req.body.mimeType || null, req.user.sub]);
          await history(q, req, a.id, 'ATTACH', { name: req.body.name });
          return rows[0];
        });
        res.status(201).json({ id: r.id, fileId: r.file_id, name: r.name });
      });
      app.delete('/api/v1/activities/:id/attachments/:aid', requirePerm('productivity:activity:read'), async (req, res) => {
        const a = await loadReadable(req, req.params.id);
        if (!canEdit(req.user, a)) throw forbidden();
        await db.query('DELETE FROM attachments WHERE id=$1 AND activity_id=$2', [req.params.aid, a.id]);
        res.status(204).end();
      });

      // ---------- Proyectos y etiquetas (UC-22) ----------
      const teamFilter = (u) => (hasPerm(u, 'productivity:read:all') ? null : u.teams || []);
      app.get('/api/v1/projects', requireUser, async (req, res) => {
        const { rows } = await db.query(`SELECT p.*, (SELECT count(*) FROM activities a WHERE a.project_id=p.id AND a.archived_at IS NULL)::int AS activity_count,
          (SELECT count(*) FROM activities a WHERE a.project_id=p.id AND a.status='DONE')::int AS done_count FROM projects p WHERE ($1::uuid[] IS NULL OR p.team_id = ANY($1)) ORDER BY p.name`, [teamFilter(req.user)]);
        res.json({ items: rows.map((p) => ({ id: p.id, teamId: p.team_id, name: p.name, color: p.color, status: p.status, startDate: p.start_date, endDate: p.end_date, activityCount: p.activity_count, progress: p.activity_count ? Math.round((p.done_count / p.activity_count) * 100) : 0 })) });
      });
      app.post('/api/v1/projects', requirePerm('productivity:activity:manage'), async (req, res) => {
        const teamId = v.uuid(req.body.teamId, 'teamId', { required: true });
        if (!leadsTeam(req.user, teamId)) throw forbidden('Solo el líder del equipo gestiona proyectos.');
        const name = v.str(req.body.name, 'name', { required: true, max: 100 });
        try {
          const { rows } = await db.query('INSERT INTO projects (team_id, name, color, start_date, end_date, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [teamId, name, req.body.color || '#2E75B6', v.date(req.body.startDate, 'startDate'), v.date(req.body.endDate, 'endDate'), req.user.sub]);
          res.status(201).json({ id: rows[0].id, teamId, name, color: rows[0].color, status: 'ACTIVE' });
        } catch (e) { if (String(e.message).includes('unique') || e.code === '23505') throw conflict('PRJ-001', 'Ya existe un proyecto con ese nombre en el equipo.'); throw e; }
      });
      app.patch('/api/v1/projects/:id', requirePerm('productivity:activity:manage'), async (req, res) => {
        const { rows } = await db.query('SELECT * FROM projects WHERE id=$1', [req.params.id]);
        if (!rows[0]) throw notFound('Proyecto');
        if (!leadsTeam(req.user, rows[0].team_id)) throw forbidden();
        const p = rows[0];
        const { rows: up } = await db.query('UPDATE projects SET name=$2, color=$3, status=$4 WHERE id=$1 RETURNING *', [p.id, v.str(req.body.name ?? p.name, 'name', { max: 100 }), req.body.color || p.color, v.enum(req.body.status ?? p.status, 'status', ['ACTIVE', 'ARCHIVED'])]);
        res.json({ id: up[0].id, name: up[0].name, color: up[0].color, status: up[0].status, teamId: up[0].team_id });
      });
      app.get('/api/v1/tags', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT * FROM tags WHERE ($1::uuid[] IS NULL OR team_id = ANY($1)) ORDER BY name', [teamFilter(req.user)]);
        res.json({ items: rows.map((t) => ({ id: t.id, teamId: t.team_id, name: t.name, color: t.color })) });
      });
      app.post('/api/v1/tags', requirePerm('productivity:activity:write'), async (req, res) => {
        const teamId = v.uuid(req.body.teamId, 'teamId', { required: true });
        if (!inTeam(req.user, teamId)) throw forbidden();
        const name = v.str(req.body.name, 'name', { required: true, max: 40 }).replace(/^#/, '');
        const { rows } = await db.query('INSERT INTO tags (team_id, name, color) VALUES ($1,$2,$3) ON CONFLICT (team_id, name) DO UPDATE SET color=EXCLUDED.color RETURNING *', [teamId, name, req.body.color || '#7F8C8D']);
        res.status(201).json({ id: rows[0].id, teamId, name: rows[0].name, color: rows[0].color });
      });
      app.delete('/api/v1/tags/:id', requirePerm('productivity:activity:manage'), async (req, res) => {
        const { rows } = await db.query('SELECT team_id FROM tags WHERE id=$1', [req.params.id]);
        if (!rows[0]) throw notFound('Etiqueta');
        if (!leadsTeam(req.user, rows[0].team_id)) throw forbidden();
        await db.query('DELETE FROM tags WHERE id=$1', [req.params.id]);
        res.status(204).end();
      });

      // ================= Pendientes (E05) =================
      const TASK_SELECT = `SELECT t.*, a.code AS activity_code, a.title AS activity_title, p.name AS project_name, p.color AS project_color,
        COALESCE((SELECT json_agg(json_build_object('id', s.id, 'title', s.title, 'done', s.done) ORDER BY s.sort_order, s.title) FROM subtasks s WHERE s.task_id=t.id), '[]'::json) AS subtasks
        FROM tasks t LEFT JOIN activities a ON a.id=t.activity_id LEFT JOIN projects p ON p.id=t.project_id`;
      const mapTask = (r) => r && ({ id: r.id, assigneeId: r.assignee_id, activityId: r.activity_id, activityCode: r.activity_code, activityTitle: r.activity_title, projectId: r.project_id, projectName: r.project_name, projectColor: r.project_color, title: r.title, notes: r.notes, dueAt: r.due_at, hasTime: r.has_time, reminderAt: r.reminder_at, priority: r.priority, status: r.status, sortOrder: r.sort_order, completedAt: r.completed_at, subtasks: r.subtasks || [], progress: r.subtasks?.length ? Math.round((r.subtasks.filter((s) => s.done).length / r.subtasks.length) * 100) : null, createdAt: r.created_at });
      const getTask = async (q, id, uid) => { const t = mapTask((await q.query(`${TASK_SELECT} WHERE t.id=$1`, [id])).rows[0]); if (!t || t.assigneeId !== uid) throw notFound('Pendiente'); return t; };
      const taskEvent = (t) => ({ id: t.id, assigneeId: t.assigneeId, title: t.title, dueAt: t.dueAt, status: t.status, priority: t.priority, completedAt: t.completedAt, activityId: t.activityId });

      app.get('/api/v1/tasks', requirePerm('productivity:task:write'), async (req, res) => {
        const status = req.query.status ? String(req.query.status).split(',') : null;
        const { rows } = await db.query(`${TASK_SELECT} WHERE t.assignee_id=$1 AND ($2::text[] IS NULL OR t.status = ANY($2)) AND ($3::uuid IS NULL OR t.activity_id=$3) ORDER BY t.status DESC, t.sort_order, t.due_at NULLS LAST, t.created_at`, [req.user.sub, status, req.query.activityId || null]);
        res.json({ items: rows.map(mapTask) });
      });
      async function resolveProject(q, name, user) {
        if (!name) return null;
        const { rows } = await q.query('SELECT id FROM projects WHERE lower(name)=lower($1) AND team_id = ANY($2) LIMIT 1', [name, user.teams || []]);
        return rows[0]?.id || null;
      }
      async function createTask(q, req, b) {
        const { rows: mx } = await q.query("SELECT COALESCE(min(sort_order),0)-1 AS n FROM tasks WHERE assignee_id=$1 AND status='TODO'", [req.user.sub]);
        const { rows } = await q.query(`INSERT INTO tasks (assignee_id, activity_id, project_id, title, notes, due_at, has_time, reminder_at, priority, sort_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [req.user.sub, b.activityId || null, b.projectId || null, b.title, b.notes || null, b.dueAt || null, !!b.hasTime, b.reminderAt || null, b.priority || 'MEDIUM', mx[0].n]);
        for (const [i, st] of (b.subtasks || []).entries()) await q.query('INSERT INTO subtasks (task_id, title, sort_order) VALUES ($1,$2,$3)', [rows[0].id, String(st).slice(0, 150), i]);
        const t = await getTask(q, rows[0].id, req.user.sub);
        await enqueue(q, SVC, 'task.upserted', taskEvent(t), t.id);
        return t;
      }
      app.post('/api/v1/tasks/quick', requirePerm('productivity:task:write'), async (req, res) => {
        const parsed = parseQuickTask(req.body.text);
        if (!parsed.title) throw badRequest('TSK-001', 'Escribe el título del pendiente.');
        const t = await db.tx(async (q) => createTask(q, req, {
          title: parsed.title.slice(0, 150), priority: parsed.priority, projectId: await resolveProject(q, parsed.project, req.user),
          dueAt: parsed.date ? localToUtc(parsed.date, parsed.time || '23:59') : null, hasTime: !!parsed.time, activityId: v.uuid(req.body.activityId, 'activityId'),
        }));
        res.status(201).json({ ...t, parsed });
      });
      app.post('/api/v1/tasks', requirePerm('productivity:task:write'), async (req, res) => {
        const b = {
          title: v.str(req.body.title, 'title', { required: true, max: 150 }), notes: v.str(req.body.notes, 'notes', { max: 5000 }),
          priority: v.enum(req.body.priority, 'priority', PRIORITIES, { def: 'MEDIUM' }), activityId: v.uuid(req.body.activityId, 'activityId'), projectId: v.uuid(req.body.projectId, 'projectId'),
          dueAt: req.body.dueAt || null, hasTime: !!req.body.hasTime, reminderAt: req.body.reminderAt || null, subtasks: req.body.subtasks,
        };
        const t = await db.tx(async (q) => createTask(q, req, b));
        res.status(201).json(t);
      });
      app.patch('/api/v1/tasks/:id', requirePerm('productivity:task:write'), async (req, res) => {
        const cur = await getTask(db, req.params.id, req.user.sub);
        const f = {
          title: req.body.title !== undefined ? v.str(req.body.title, 'title', { required: true, max: 150 }) : cur.title,
          notes: req.body.notes !== undefined ? v.str(req.body.notes, 'notes', { max: 5000 }) : cur.notes,
          priority: v.enum(req.body.priority ?? cur.priority, 'priority', PRIORITIES),
          dueAt: req.body.dueAt !== undefined ? req.body.dueAt : cur.dueAt,
          hasTime: req.body.hasTime !== undefined ? !!req.body.hasTime : cur.hasTime,
          reminderAt: req.body.reminderAt !== undefined ? req.body.reminderAt : cur.reminderAt,
          projectId: req.body.projectId !== undefined ? v.uuid(req.body.projectId, 'projectId') : cur.projectId,
          activityId: req.body.activityId !== undefined ? v.uuid(req.body.activityId, 'activityId') : cur.activityId,
          status: v.enum(req.body.status ?? cur.status, 'status', ['TODO', 'DONE']),
        };
        const t = await db.tx(async (q) => {
          await q.query(`UPDATE tasks SET title=$2, notes=$3, priority=$4, due_at=$5::timestamptz, has_time=$6, reminder_at=$7::timestamptz, project_id=$8, activity_id=$9, status=$10::text,
            completed_at = CASE WHEN $10::text='DONE' AND status<>'DONE' THEN now() WHEN $10::text='TODO' THEN NULL ELSE completed_at END,
            reminder_sent_at = CASE WHEN reminder_at IS DISTINCT FROM $7::timestamptz THEN NULL ELSE reminder_sent_at END,
            due_soon_sent_at = CASE WHEN due_at IS DISTINCT FROM $5::timestamptz THEN NULL ELSE due_soon_sent_at END, updated_at=now() WHERE id=$1`,
          [cur.id, f.title, f.notes, f.priority, f.dueAt, f.hasTime, f.reminderAt, f.projectId, f.activityId, f.status]);
          const t2 = await getTask(q, cur.id, req.user.sub);
          await enqueue(q, SVC, 'task.upserted', taskEvent(t2), t2.id);
          return t2;
        });
        res.json(t);
      });
      app.delete('/api/v1/tasks/:id', requirePerm('productivity:task:write'), async (req, res) => {
        const cur = await getTask(db, req.params.id, req.user.sub);
        await db.tx(async (q) => { await q.query('DELETE FROM tasks WHERE id=$1', [cur.id]); await enqueue(q, SVC, 'task.deleted', { id: cur.id, assigneeId: cur.assigneeId }, cur.id); });
        res.status(204).end();
      });
      app.put('/api/v1/tasks/order', requirePerm('productivity:task:write'), async (req, res) => {
        const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
        await db.tx(async (q) => { for (const [i, id] of ids.entries()) await q.query('UPDATE tasks SET sort_order=$3 WHERE id=$1 AND assignee_id=$2', [id, req.user.sub, i]); });
        res.json({ ok: true });
      });
      app.post('/api/v1/tasks/:id/subtasks', requirePerm('productivity:task:write'), async (req, res) => {
        const t = await getTask(db, req.params.id, req.user.sub);
        await db.query('INSERT INTO subtasks (task_id, title, sort_order) VALUES ($1,$2,$3)', [t.id, v.str(req.body.title, 'title', { required: true, max: 150 }), t.subtasks.length]);
        res.status(201).json(await getTask(db, t.id, req.user.sub));
      });
      app.patch('/api/v1/tasks/:id/subtasks/:sid', requirePerm('productivity:task:write'), async (req, res) => {
        const t = await getTask(db, req.params.id, req.user.sub);
        await db.query('UPDATE subtasks SET done=COALESCE($3, done), title=COALESCE($4, title) WHERE id=$1 AND task_id=$2', [req.params.sid, t.id, req.body.done ?? null, req.body.title ?? null]);
        res.json(await getTask(db, t.id, req.user.sub));
      });
      app.delete('/api/v1/tasks/:id/subtasks/:sid', requirePerm('productivity:task:write'), async (req, res) => {
        const t = await getTask(db, req.params.id, req.user.sub);
        await db.query('DELETE FROM subtasks WHERE id=$1 AND task_id=$2', [req.params.sid, t.id]);
        res.json(await getTask(db, t.id, req.user.sub));
      });

      // "Mi día" (UC-26): pendientes + ocurrencias + actividades a demanda del usuario.
      app.get('/api/v1/my-day', requireUser, async (req, res) => {
        const uid = req.user.sub;
        const today = todayLocal();
        const horizon = addDays(today, 7);
        const { rows: tasks } = await db.query(`${TASK_SELECT} WHERE t.assignee_id=$1 AND (t.status='TODO' OR t.completed_at >= now() - interval '18 hours') ORDER BY t.sort_order, t.due_at NULLS LAST`, [uid]);
        const mine = `(a.owner_id=$1 OR EXISTS (SELECT 1 FROM activity_assignees x WHERE x.activity_id=a.id AND x.user_id=$1))`;
        const { rows: occ } = await db.query(`SELECT o.id, o.scheduled_date, o.status, a.id AS activity_id, a.code, a.title, a.priority, a.estimated_minutes FROM activity_occurrences o JOIN activities a ON a.id=o.activity_id
          WHERE ${mine} AND a.archived_at IS NULL AND ((o.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND o.scheduled_date <= $2) OR (o.status='DONE' AND o.scheduled_date = $3)) ORDER BY o.scheduled_date`, [uid, horizon, today]);
        const { rows: acts } = await db.query(`SELECT a.id, a.code, a.title, a.priority, a.status, a.due_date, a.estimated_minutes FROM activities a WHERE ${mine} AND a.archived_at IS NULL AND a.type='ON_DEMAND' AND a.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND (a.due_date IS NULL OR a.due_date <= $2) ORDER BY a.due_date NULLS LAST`, [uid, horizon]);
        const groups = { overdue: [], today: [], upcoming: [], noDate: [] };
        const place = (item, date) => {
          if (!date) groups.noDate.push(item);
          else if (date < today && item.status !== 'DONE') groups.overdue.push(item);
          else if (date === today || (date < today && item.status === 'DONE')) groups.today.push(item);
          else groups.upcoming.push(item);
        };
        for (const r of tasks) { const t = mapTask(r); place({ kind: 'task', ...t, status: t.status === 'TODO' ? 'PENDING' : 'DONE', date: t.dueAt ? todayLocal(new Date(t.dueAt)) : null }, t.dueAt ? todayLocal(new Date(t.dueAt)) : null); }
        for (const o of occ) place({ kind: 'occurrence', id: o.id, activityId: o.activity_id, code: o.code, title: o.title, priority: o.priority, status: o.status, date: o.scheduled_date, estimatedMinutes: o.estimated_minutes }, o.scheduled_date);
        for (const a of acts) place({ kind: 'activity', id: a.id, activityId: a.id, code: a.code, title: a.title, priority: a.priority, status: a.status, date: a.due_date, estimatedMinutes: a.estimated_minutes }, a.due_date);
        const { rows: done } = await db.query("SELECT count(*)::int AS n FROM tasks WHERE assignee_id=$1 AND completed_at::date = $2::date", [uid, today]);
        res.json({ today, groups, completedToday: done[0].n + groups.today.filter((x) => x.kind === 'occurrence' && x.status === 'DONE').length });
      });

      // ================= Registro de tiempo (E06) =================
      const mapTime = (r) => ({ id: r.id, userId: r.user_id, activityId: r.activity_id, activityCode: r.code, activityTitle: r.title, occurrenceId: r.occurrence_id, workDate: r.work_date, minutes: r.minutes, note: r.note, source: r.source, createdAt: r.created_at });
      async function weekLocked(q, userId, date) {
        const { rows } = await q.query('SELECT status FROM timesheets WHERE user_id=$1 AND iso_week=$2', [userId, isoWeek(date)]);
        return rows[0] && ['SUBMITTED', 'APPROVED'].includes(rows[0].status) ? rows[0].status : null;
      }
      app.get('/api/v1/time-entries', requirePerm('productivity:time:write', 'productivity:time:approve'), async (req, res) => {
        let userId = req.query.userId || req.user.sub;
        if (userId !== req.user.sub && !hasPerm(req.user, 'productivity:time:approve')) throw forbidden();
        const from = v.date(req.query.from, 'from') || addDays(todayLocal(), -6);
        const to = v.date(req.query.to, 'to') || todayLocal();
        const { rows } = await db.query(`SELECT te.*, a.code, a.title FROM time_entries te JOIN activities a ON a.id=te.activity_id WHERE te.user_id=$1 AND te.work_date BETWEEN $2 AND $3 AND ($4::uuid IS NULL OR te.activity_id=$4) ORDER BY te.work_date DESC, te.created_at DESC`, [userId, from, to, req.query.activityId || null]);
        res.json({ items: rows.map(mapTime) });
      });
      app.post('/api/v1/time-entries', requirePerm('productivity:time:write'), async (req, res) => {
        const a = await loadReadable(req, req.body.activityId);
        const workDate = v.date(req.body.workDate, 'workDate') || todayLocal();
        if (workDate > todayLocal()) throw badRequest('TIME-003', 'No puedes registrar tiempo en fechas futuras.');
        const minutes = req.body.minutes !== undefined ? Math.round(Number(req.body.minutes)) : parseDuration(req.body.duration);
        if (!Number.isFinite(minutes) || minutes < 1) throw badRequest('TIME-004', 'Duración inválida. Usa formatos como 1h30, 90m o 1.5.', { field: 'duration' });
        const e = await db.tx(async (q) => {
          const locked = await weekLocked(q, req.user.sub, workDate);
          if (locked) throw conflict('TIME-002', 'La semana ya fue enviada o aprobada. Solicita al líder rechazarla para editar.');
          const { rows: sum } = await q.query('SELECT COALESCE(sum(minutes),0)::int AS m FROM time_entries WHERE user_id=$1 AND work_date=$2', [req.user.sub, workDate]);
          if (sum[0].m + minutes > 1440) throw badRequest('TIME-001', 'No puedes registrar más de 24 h en un día.');
          const { rows } = await q.query('INSERT INTO time_entries (user_id, activity_id, occurrence_id, work_date, minutes, note, source) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *', [req.user.sub, a.id, v.uuid(req.body.occurrenceId, 'occurrenceId'), workDate, minutes, v.str(req.body.note, 'note', { max: 300 }), req.body.source === 'TIMER' ? 'TIMER' : 'MANUAL']);
          await enqueue(q, SVC, 'time.logged', { id: rows[0].id, userId: req.user.sub, activityId: a.id, teamId: a.teamId, workDate, minutes, estimatedMinutes: a.estimatedMinutes }, rows[0].id);
          await history(q, req, a.id, 'TIME', { minutes, workDate });
          return rows[0];
        });
        res.status(201).json(mapTime({ ...e, code: a.code, title: a.title }));
      });
      app.delete('/api/v1/time-entries/:id', requirePerm('productivity:time:write'), async (req, res) => {
        const { rows } = await db.query('SELECT * FROM time_entries WHERE id=$1 AND user_id=$2', [req.params.id, req.user.sub]);
        if (!rows[0]) throw notFound('Registro');
        await db.tx(async (q) => {
          if (await weekLocked(q, req.user.sub, rows[0].work_date)) throw conflict('TIME-002', 'La semana ya fue enviada o aprobada. Solicita al líder rechazarla para editar.');
          await q.query('DELETE FROM time_entries WHERE id=$1', [rows[0].id]);
          await enqueue(q, SVC, 'time.deleted', { id: rows[0].id }, rows[0].id);
        });
        res.status(204).end();
      });

      app.get('/api/v1/timesheets/me', requirePerm('productivity:time:write'), async (req, res) => {
        const week = req.query.week || isoWeek(todayLocal());
        const { from, to } = weekRange(week);
        const { rows } = await db.query('SELECT * FROM timesheets WHERE user_id=$1 AND iso_week=$2', [req.user.sub, week]);
        const { rows: e } = await db.query('SELECT te.*, a.code, a.title FROM time_entries te JOIN activities a ON a.id=te.activity_id WHERE te.user_id=$1 AND te.work_date BETWEEN $2 AND $3 ORDER BY te.work_date', [req.user.sub, from, to]);
        res.json({ week, from, to, status: rows[0]?.status || 'OPEN', comment: rows[0]?.comment || null, decidedAt: rows[0]?.decided_at || null, entries: e.map(mapTime), totalMinutes: e.reduce((s, x) => s + x.minutes, 0) });
      });
      app.post('/api/v1/timesheets/me/:week/submit', requirePerm('productivity:time:write'), async (req, res) => {
        const week = req.params.week;
        if (!/^\d{4}-W\d{2}$/.test(week)) throw badRequest('TIME-005', 'Semana inválida.');
        await db.tx(async (q) => {
          await q.query("INSERT INTO timesheets (user_id, iso_week, status, submitted_at) VALUES ($1,$2,'SUBMITTED', now()) ON CONFLICT (user_id, iso_week) DO UPDATE SET status='SUBMITTED', submitted_at=now(), comment=NULL WHERE timesheets.status IN ('OPEN','REJECTED')", [req.user.sub, week]);
          const leaders = (await q.query('SELECT DISTINCT leader_id FROM team_cache WHERE $1 = ANY(member_ids) AND leader_id IS NOT NULL AND leader_id <> $1', [req.user.sub])).rows.map((r) => r.leader_id);
          await enqueue(q, SVC, 'timesheet.submitted', { userId: req.user.sub, userName: req.user.name, week, leaderIds: leaders }, req.user.sub);
        });
        res.json({ ok: true });
      });
      app.get('/api/v1/timesheets/team', requirePerm('productivity:time:approve'), async (req, res) => {
        const week = req.query.week || isoWeek(todayLocal());
        const { from, to } = weekRange(week);
        const { rows: teams } = await db.query('SELECT * FROM team_cache WHERE leader_id=$1 OR $2', [req.user.sub, isAdmin(req.user)]);
        const members = [...new Set(teams.flatMap((t) => t.member_ids))].filter((m) => m !== req.user.sub || isAdmin(req.user));
        const { rows } = await db.query(`SELECT m.uid AS user_id, COALESCE((SELECT sum(minutes) FROM time_entries te WHERE te.user_id=m.uid AND te.work_date BETWEEN $2 AND $3),0)::int AS minutes,
          COALESCE((SELECT json_object_agg(d, mins) FROM (SELECT work_date::text AS d, sum(minutes)::int AS mins FROM time_entries te WHERE te.user_id=m.uid AND te.work_date BETWEEN $2 AND $3 GROUP BY work_date) z), '{}'::json) AS by_day,
          ts.status, ts.submitted_at, ts.comment FROM unnest($1::uuid[]) AS m(uid) LEFT JOIN timesheets ts ON ts.user_id=m.uid AND ts.iso_week=$4`, [members, from, to, week]);
        res.json({ week, from, to, items: rows.map((r) => ({ userId: r.user_id, minutes: r.minutes, byDay: r.by_day, status: r.status || 'OPEN', submittedAt: r.submitted_at, comment: r.comment })) });
      });
      for (const decision of ['approve', 'reject']) {
        app.post(`/api/v1/timesheets/:userId/:week/${decision}`, requirePerm('productivity:time:approve'), async (req, res) => {
          const { userId, week } = req.params;
          const { rows: t } = await db.query('SELECT 1 FROM team_cache WHERE leader_id=$1 AND $2 = ANY(member_ids)', [req.user.sub, userId]);
          if (!t.length && !isAdmin(req.user)) throw forbidden('Solo puedes aprobar hojas de tu equipo.');
          if (decision === 'reject' && !String(req.body.comment || '').trim()) throw badRequest('TIME-006', 'Indica el motivo del rechazo.');
          await db.tx(async (q) => {
            await q.query(`INSERT INTO timesheets (user_id, iso_week, status, decided_by, decided_at, comment) VALUES ($1,$2,$3,$4,now(),$5)
              ON CONFLICT (user_id, iso_week) DO UPDATE SET status=$3, decided_by=$4, decided_at=now(), comment=$5`, [userId, week, decision === 'approve' ? 'APPROVED' : 'REJECTED', req.user.sub, req.body.comment || null]);
            await audit(q, SVC, req, 'timesheet', `${userId}:${week}`, decision.toUpperCase(), { comment: req.body.comment });
            await enqueue(q, SVC, decision === 'approve' ? 'timesheet.approved' : 'timesheet.rejected', { userId, week, by: req.user.name, comment: req.body.comment || null }, userId);
          });
          res.json({ ok: true });
        });
      }

      // ================= Internos (jobs del Scheduler) =================
      app.post('/internal/jobs/generate-occurrences', requireInternal, async (_req, res) => {
        const s = await getSettings();
        const { rows } = await db.query("SELECT id FROM activities WHERE type='RECURRENT' AND NOT recurrence_paused AND status <> 'CANCELLED' AND archived_at IS NULL");
        let n = 0;
        for (const r of rows) n += await db.tx(async (q) => generateOccurrences(q, await getAct(q, r.id), s));
        res.json({ activities: rows.length, created: n });
      });
      app.post('/internal/jobs/reminders', requireInternal, async (_req, res) => {
        const out = await db.tx(async (q) => {
          const { rows: rem } = await q.query("UPDATE tasks SET reminder_sent_at=now() WHERE status='TODO' AND reminder_at <= now() AND reminder_sent_at IS NULL RETURNING id, assignee_id, title, due_at");
          for (const t of rem) await enqueue(q, SVC, 'task.reminder', { taskId: t.id, userId: t.assignee_id, title: t.title, dueAt: t.due_at }, t.id);
          const { rows: soon } = await q.query("UPDATE tasks SET due_soon_sent_at=now() WHERE status='TODO' AND due_at BETWEEN now() AND now() + interval '24 hours' AND due_soon_sent_at IS NULL RETURNING id, assignee_id, title, due_at");
          for (const t of soon) await enqueue(q, SVC, 'task.due_soon', { taskId: t.id, userId: t.assignee_id, title: t.title, dueAt: t.due_at }, t.id);
          return { reminders: rem.length, dueSoon: soon.length };
        });
        res.json(out);
      });
      app.post('/internal/jobs/overdue', requireInternal, async (_req, res) => {
        const today = todayLocal();
        const out = await db.tx(async (q) => {
          const { rows: a } = await q.query("UPDATE activities SET overdue_notified_at=now() WHERE type='ON_DEMAND' AND archived_at IS NULL AND status IN ('PENDING','IN_PROGRESS','BLOCKED') AND due_date < $1 AND overdue_notified_at IS NULL RETURNING id, code, title, owner_id, due_date, team_id", [today]);
          for (const r of a) await enqueue(q, SVC, 'activity.overdue', { activityId: r.id, code: r.code, title: r.title, ownerId: r.owner_id, dueDate: r.due_date, teamId: r.team_id }, r.id);
          const { rows: o } = await q.query(`UPDATE activity_occurrences o SET overdue_notified_at=now() FROM activities a WHERE a.id=o.activity_id AND o.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND o.scheduled_date < $1 AND o.overdue_notified_at IS NULL
            RETURNING o.id, a.id AS activity_id, a.code, a.title, a.owner_id, o.scheduled_date, a.team_id`, [today]);
          for (const r of o) await enqueue(q, SVC, 'activity.overdue', { activityId: r.activity_id, occurrenceId: r.id, code: r.code, title: r.title, ownerId: r.owner_id, dueDate: r.scheduled_date, teamId: r.team_id }, r.id);
          return { activities: a.length, occurrences: o.length };
        });
        res.json(out);
      });
      app.post('/internal/jobs/archive', requireInternal, async (_req, res) => {
        const s = await getSettings();
        const { rows } = await db.query(`UPDATE activities SET archived_at=now() WHERE archived_at IS NULL AND type='ON_DEMAND' AND status IN ('DONE','CANCELLED') AND COALESCE(completed_at, updated_at) < now() - ($1 || ' days')::interval RETURNING id`, [String(s.archiveAfterDays)]);
        for (const r of rows) await db.tx((q) => publishActivity(q, 'activity.updated', r.id));
        res.json({ archived: rows.length });
      });
      app.get('/internal/activities/:id', requireInternal, async (req, res) => { const a = await getAct(db, req.params.id); if (!a) throw notFound('Actividad'); res.json(a); });

      // ================= Eventos consumidos =================
      await bus.subscribe(['team.updated', 'settings.updated', 'user.deactivated'], idempotent(db, async (evt) => {
        const d = evt.data;
        if (evt.type === 'settings.updated') return invalidateSettings();
        if (evt.type === 'team.updated') {
          await db.query('INSERT INTO team_cache (team_id, name, leader_id, member_ids, active) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (team_id) DO UPDATE SET name=$2, leader_id=$3, member_ids=$4, active=$5', [d.id, d.name, d.leaderId, d.memberIds || [], d.active !== false]);
        }
        if (evt.type === 'user.deactivated') {
          // UC-08: las actividades abiertas del usuario quedan listadas para reasignación (se notifica a los líderes).
          const { rows } = await db.query("SELECT a.team_id, count(*)::int AS n, tc.leader_id FROM activities a LEFT JOIN team_cache tc ON tc.team_id=a.team_id WHERE a.owner_id=$1 AND a.status IN ('PENDING','IN_PROGRESS','BLOCKED') AND a.archived_at IS NULL GROUP BY a.team_id, tc.leader_id", [d.userId]);
          await db.tx(async (q) => { for (const r of rows) if (r.leader_id) await enqueue(q, SVC, 'activity.reassignment_needed', { userId: d.userId, teamId: r.team_id, leaderId: r.leader_id, count: r.n }, d.userId); });
        }
      }));
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
