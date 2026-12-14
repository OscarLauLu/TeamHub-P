// Analytics Service (CQRS de lectura): construye proyecciones a partir de eventos de dominio y sirve los KPIs
// de los dashboards, alertas de presupuesto, búsqueda global y exportaciones a Excel/CSV. Nunca lee BD ajenas.
import ExcelJS from 'exceljs';
import { bootService, requireUser, requireInternal, badRequest, forbidden, isAdmin, inTeam, hasPerm, leadsTeam } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { getSettings, invalidateSettings } from '../../packages/common/client.js';
import { v, todayLocal, addDays, isoWeek } from '../../packages/common/util.js';

const SVC = 'analytics';
const OPEN = "('PENDING','IN_PROGRESS','BLOCKED')";
const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS users_p (id uuid PRIMARY KEY, name varchar(120), email varchar(150), status varchar(10), team_ids uuid[] NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS teams_p (id uuid PRIMARY KEY, name varchar(80), leader_id uuid, member_ids uuid[] NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS act_p (
  id uuid PRIMARY KEY, code varchar(12), title varchar(150), team_id uuid, owner_id uuid, assignee_ids uuid[] NOT NULL DEFAULT '{}', project_id uuid, project_name varchar(100),
  type varchar(10), status varchar(12), priority varchar(8), due_date date, created_at timestamptz, started_at timestamptz, completed_at timestamptz, archived boolean NOT NULL DEFAULT false,
  estimated_minutes int, tags text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS occ_p (id uuid PRIMARY KEY, activity_id uuid, code varchar(12), title varchar(150), team_id uuid, owner_id uuid, assignee_ids uuid[] NOT NULL DEFAULT '{}', project_id uuid, priority varchar(8), scheduled_date date, status varchar(12), completed_at timestamptz, estimated_minutes int);
CREATE INDEX IF NOT EXISTS ix_occ_p ON occ_p (team_id, scheduled_date);
CREATE TABLE IF NOT EXISTS task_p (id uuid PRIMARY KEY, assignee_id uuid, title varchar(150), due_at timestamptz, status varchar(6), priority varchar(8), completed_at timestamptz);
CREATE TABLE IF NOT EXISTS time_p (id uuid PRIMARY KEY, user_id uuid, activity_id uuid, team_id uuid, work_date date, minutes int);
CREATE TABLE IF NOT EXISTS tx_p (
  id uuid PRIMARY KEY, code varchar(12), tx_type varchar(7), scope varchar(8), owner_id uuid, created_by uuid, category_id uuid, category_name varchar(50), category_color char(7),
  parent_category_id uuid, parent_category_name varchar(50), parent_category_color char(7), account_id uuid, account_name varchar(60), amount numeric(14,2), currency char(3), amount_pen numeric(14,2),
  tx_date date, status varchar(18), receipt_status varchar(16), vendor varchar(120), description varchar(250), payment_method varchar(12)
);
CREATE INDEX IF NOT EXISTS ix_tx_p ON tx_p (scope, owner_id, tx_date);
ALTER TABLE tx_p ADD COLUMN IF NOT EXISTS parent_category_icon varchar(30);
CREATE TABLE IF NOT EXISTS budget_p (scope varchar(8), owner_id uuid, year smallint, month smallint, category_id uuid, name varchar(50), color char(7), planned numeric(14,2), thresholds smallint[], PRIMARY KEY (scope, owner_id, year, month, category_id));
CREATE TABLE IF NOT EXISTS budget_alerts (scope varchar(8), owner_id uuid, year smallint, month smallint, category_id uuid, threshold smallint, sent_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (scope, owner_id, year, month, category_id, threshold));
CREATE TABLE IF NOT EXISTS search_index (entity varchar(12), entity_id uuid, title varchar(250), body text, owner_id uuid, team_id uuid, scope varchar(8), url varchar(200), extra jsonb, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (entity, entity_id));
`;

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const monthStart = (ym) => `${ym}-01`;
const prevMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };

export async function start() {
  return bootService({
    name: SVC, schema: 'ana', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      // ================= Proyecciones =================
      const index = (q, entity, id, title, body, ownerId, teamId, scope, url, extra = {}) =>
        q.query(`INSERT INTO search_index (entity, entity_id, title, body, owner_id, team_id, scope, url, extra, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
          ON CONFLICT (entity, entity_id) DO UPDATE SET title=$3, body=$4, owner_id=$5, team_id=$6, scope=$7, url=$8, extra=$9, updated_at=now()`, [entity, id, title?.slice(0, 250), body, ownerId, teamId, scope, url, JSON.stringify(extra)]);

      await bus.subscribe(['user.created', 'user.updated', 'team.updated', 'activity.*', 'occurrence.*', 'task.upserted', 'task.deleted', 'time.logged', 'time.deleted', 'expense.*', 'income.*', 'budget.updated', 'settings.updated'], idempotent(db, async (evt) => {
        const d = evt.data;
        const t = evt.type;
        if (t === 'settings.updated') return invalidateSettings();
        await db.tx(async (q) => {
          if (t === 'user.created' || t === 'user.updated') {
            await q.query('INSERT INTO users_p (id, name, email, status, team_ids) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET name=$2, email=$3, status=$4, team_ids=$5', [d.id, d.fullName, d.email, d.status, d.teamIds || []]);
          } else if (t === 'team.updated') {
            await q.query('INSERT INTO teams_p (id, name, leader_id, member_ids) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET name=$2, leader_id=$3, member_ids=$4', [d.id, d.name, d.leaderId, d.memberIds || []]);
          } else if (t.startsWith('activity.') && d.id && d.code && ['activity.created', 'activity.updated', 'activity.status_changed'].includes(t)) {
            await q.query(`INSERT INTO act_p (id, code, title, team_id, owner_id, assignee_ids, project_id, project_name, type, status, priority, due_date, created_at, started_at, completed_at, archived, estimated_minutes, tags)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT (id) DO UPDATE SET code=$2, title=$3, team_id=$4, owner_id=$5, assignee_ids=$6, project_id=$7, project_name=$8, type=$9, status=$10, priority=$11, due_date=$12, started_at=$14, completed_at=$15, archived=$16, estimated_minutes=$17, tags=$18`,
            [d.id, d.code, d.title, d.teamId, d.ownerId, d.assigneeIds || [], d.projectId, d.projectName, d.type, d.status, d.priority, d.dueDate, d.createdAt, d.startedAt, d.completedAt, !!d.archivedAt, d.estimatedMinutes, (d.tags || []).map((x) => x.name)]);
            await index(q, 'activity', d.id, `${d.code} · ${d.title}`, [d.projectName, ...(d.tags || []).map((x) => x.name)].filter(Boolean).join(' '), d.ownerId, d.teamId, 'TEAM', `/productividad/actividades?id=${d.id}`, { status: d.status });
          } else if (t === 'occurrence.upserted') {
            await q.query(`INSERT INTO occ_p (id, activity_id, code, title, team_id, owner_id, assignee_ids, project_id, priority, scheduled_date, status, completed_at, estimated_minutes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
              ON CONFLICT (id) DO UPDATE SET title=$4, team_id=$5, owner_id=$6, assignee_ids=$7, project_id=$8, priority=$9, status=$11, completed_at=$12, estimated_minutes=$13`,
            [d.id, d.activityId, d.code, d.title, d.teamId, d.ownerId, d.assigneeIds || [], d.projectId, d.priority, d.scheduledDate, d.status, d.completedAt, d.estimatedMinutes]);
          } else if (t === 'occurrence.deleted') {
            await q.query('DELETE FROM occ_p WHERE id=$1', [d.id]);
          } else if (t === 'task.upserted') {
            await q.query('INSERT INTO task_p (id, assignee_id, title, due_at, status, priority, completed_at) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO UPDATE SET title=$3, due_at=$4, status=$5, priority=$6, completed_at=$7', [d.id, d.assigneeId, d.title, d.dueAt, d.status, d.priority, d.completedAt]);
            await index(q, 'task', d.id, d.title, '', d.assigneeId, null, 'PERSONAL', '/productividad/pendientes', { status: d.status });
          } else if (t === 'task.deleted') {
            await q.query('DELETE FROM task_p WHERE id=$1', [d.id]);
            await q.query("DELETE FROM search_index WHERE entity='task' AND entity_id=$1", [d.id]);
          } else if (t === 'time.logged') {
            await q.query('INSERT INTO time_p (id, user_id, activity_id, team_id, work_date, minutes) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING', [d.id, d.userId, d.activityId, d.teamId, d.workDate, d.minutes]);
          } else if (t === 'time.deleted') {
            await q.query('DELETE FROM time_p WHERE id=$1', [d.id]);
          } else if (t.startsWith('expense.') || t.startsWith('income.')) {
            await q.query(`INSERT INTO tx_p (id, code, tx_type, scope, owner_id, created_by, category_id, category_name, category_color, parent_category_id, parent_category_name, parent_category_color, account_id, account_name, amount, currency, amount_pen, tx_date, status, receipt_status, vendor, description, payment_method)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) ON CONFLICT (id) DO UPDATE SET category_id=$7, category_name=$8, category_color=$9, parent_category_id=$10, parent_category_name=$11, parent_category_color=$12,
              account_id=$13, account_name=$14, amount=$15, currency=$16, amount_pen=$17, tx_date=$18, status=$19, receipt_status=$20, vendor=$21, description=$22, payment_method=$23`,
            [d.id, d.code, d.txType, d.ownerScope, d.ownerId, d.createdBy, d.categoryId, d.categoryName, d.categoryColor, d.parentCategoryId, d.parentCategoryName, d.parentCategoryColor, d.accountId, d.accountName, d.amount, d.currency, d.amountPen, d.date, d.status, d.receiptStatus, d.vendor, d.description, d.paymentMethod]);
            await index(q, d.txType === 'EXPENSE' ? 'expense' : 'income', d.id, `${d.code} · ${d.vendor || d.description || d.categoryName}`, [d.description, d.categoryName, d.parentCategoryName, d.payer].filter(Boolean).join(' '),
              d.ownerScope === 'PERSONAL' ? d.ownerId : d.createdBy, d.ownerScope === 'TEAM' ? d.ownerId : null, d.ownerScope, `/finanzas/${d.txType === 'EXPENSE' ? 'gastos' : 'ingresos'}?id=${d.id}`, { amountPen: d.amountPen, date: d.date, status: d.status });
            await q.query('UPDATE tx_p SET parent_category_icon=$2 WHERE id=$1', [d.id, d.parentCategoryIcon || null]);
            if (d.txType === 'EXPENSE') await checkBudget(q, d.ownerScope, d.ownerId, d.date, d.parentCategoryId);
          } else if (t === 'budget.updated') {
            await q.query('DELETE FROM budget_p WHERE scope=$1 AND owner_id=$2 AND year=$3 AND month=$4', [d.scope, d.ownerId, d.year, d.month]);
            for (const l of d.lines) await q.query('INSERT INTO budget_p VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [d.scope, d.ownerId, d.year, d.month, l.categoryId, l.name, l.color, l.planned, l.thresholds]);
            for (const l of d.lines) await checkBudget(q, d.scope, d.ownerId, `${d.year}-${String(d.month).padStart(2, '0')}-01`, l.categoryId);
          }
        });
      }));

      // Alertas de consumo de presupuesto (UC-46) — se emiten una sola vez por umbral y mes.
      async function checkBudget(q, scope, ownerId, date, categoryId) {
        if (!categoryId || !date) return;
        const y = +date.slice(0, 4); const m = +date.slice(5, 7);
        const { rows: b } = await q.query('SELECT * FROM budget_p WHERE scope=$1 AND owner_id=$2 AND year=$3 AND month=$4 AND category_id=$5', [scope, ownerId, y, m, categoryId]);
        if (!b[0] || !(b[0].planned > 0)) return;
        const { rows: s } = await q.query(`SELECT COALESCE(sum(amount_pen),0) AS spent FROM tx_p WHERE scope=$1 AND owner_id=$2 AND tx_type='EXPENSE' AND status NOT IN ('VOIDED','PENDING_REVIEW') AND parent_category_id=$3 AND date_part('year',tx_date)=$4 AND date_part('month',tx_date)=$5`, [scope, ownerId, categoryId, y, m]);
        const consumption = (s[0].spent / b[0].planned) * 100;
        for (const th of (b[0].thresholds || [80, 100]).slice().sort((a, c) => c - a)) {
          if (consumption >= th) {
            const { rows: ins } = await q.query('INSERT INTO budget_alerts (scope, owner_id, year, month, category_id, threshold) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING threshold', [scope, ownerId, y, m, categoryId, th]);
            if (ins[0]) await enqueue(q, SVC, 'budget.threshold_reached', { scope, ownerId, teamId: scope === 'TEAM' ? ownerId : null, year: y, month: m, categoryId, categoryName: b[0].name, threshold: th, consumption: Math.round(consumption), planned: b[0].planned, spent: s[0].spent }, `${ownerId}:${categoryId}`);
            break;
          }
        }
      }

      // ================= Dashboard de Productividad (E11) =================
      function prodScope(req) {
        const u = req.user;
        const teamId = req.query.teamId ? v.uuid(req.query.teamId, 'teamId') : null;
        const userId = req.query.userId ? v.uuid(req.query.userId, 'userId') : null;
        const teamView = hasPerm(u, 'dashboard:productivity:team') || isAdmin(u);
        if (teamId && !(inTeam(u, teamId) || hasPerm(u, 'productivity:read:all'))) throw forbidden();
        if (!teamView) return { teamId, userId: u.sub }; // colaborador: solo su vista personal
        if (userId && userId !== u.sub && teamId && !leadsTeam(u, teamId) && !hasPerm(u, 'productivity:read:all')) throw forbidden();
        return { teamId, userId, teams: hasPerm(u, 'productivity:read:all') ? null : u.teams || [] };
      }
      app.get('/api/v1/dashboards/productivity', requireUser, async (req, res) => {
        const today = todayLocal();
        const from = v.date(req.query.from, 'from') || `${today.slice(0, 7)}-01`;
        const to = v.date(req.query.to, 'to') || today;
        const days = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1);
        const pFrom = addDays(from, -days); const pTo = addDays(from, -1);
        const sc = prodScope(req);
        const projectId = req.query.projectId || null;
        const type = req.query.type || null;
        // Filtro común (actividades/ocurrencias): $1 teamId, $2 userId, $3 teams[], $4 projectId
        const F = (alias) => `($1::uuid IS NULL OR ${alias}.team_id=$1) AND ($2::uuid IS NULL OR ${alias}.owner_id=$2 OR $2 = ANY(${alias}.assignee_ids)) AND ($3::uuid[] IS NULL OR ${alias}.team_id = ANY($3)) AND ($4::uuid IS NULL OR ${alias}.project_id=$4)`;
        const base = [sc.teamId, sc.userId, sc.teams ?? null, projectId];
        const items = (ti = 5) => `
          SELECT 'A' AS k, a.id, a.code, a.title, a.owner_id, a.priority, a.status, a.due_date AS due, a.completed_at, a.estimated_minutes FROM act_p a WHERE a.type='ON_DEMAND' AND NOT a.archived AND ${F('a')} AND ($${ti}::text IS NULL OR $${ti}='ON_DEMAND')
          UNION ALL
          SELECT 'O', o.id, o.code, o.title, o.owner_id, o.priority, o.status, o.scheduled_date, o.completed_at, o.estimated_minutes FROM occ_p o WHERE ${F('o')} AND ($${ti}::text IS NULL OR $${ti}='RECURRENT')`;
        const P = [...base, type];
        const kpi = async (f, t) => (await db.query(`WITH w AS (${items()})
          SELECT count(*) FILTER (WHERE status='DONE' AND completed_at::date BETWEEN $6 AND $7)::int AS completed,
                 count(*) FILTER (WHERE status='DONE' AND due BETWEEN $6 AND $7 AND (completed_at AT TIME ZONE 'America/Lima')::date <= due)::int AS on_time,
                 count(*) FILTER (WHERE status<>'CANCELLED' AND due BETWEEN $6 AND LEAST($7, $8::date))::int AS with_due
          FROM w`, [...P, f, t, today])).rows[0];
        const cur = await kpi(from, to);
        const prev = await kpi(pFrom, pTo);
        const { rows: open } = await db.query(`WITH w AS (${items()}) SELECT count(*) FILTER (WHERE status IN ${OPEN} AND (due IS NULL OR due <= $6))::int AS open, count(*) FILTER (WHERE status IN ${OPEN} AND due < $7)::int AS overdue FROM w`, [...P, addDays(today, 7), today]);
        const { rows: tasksOpen } = await db.query("SELECT count(*)::int AS n FROM task_p WHERE status='TODO' AND ($1::uuid IS NULL OR assignee_id=$1) AND ($2::uuid[] IS NULL OR assignee_id IN (SELECT id FROM users_p WHERE team_ids && $2))", [sc.userId, sc.teamId ? [sc.teamId] : sc.teams ?? null]);
        const { rows: byStatus } = await db.query(`WITH w AS (${items()}) SELECT status, count(*)::int AS n FROM w WHERE (due BETWEEN $6 AND $7) OR (status IN ${OPEN} AND (due IS NULL OR due < $6)) OR (status='DONE' AND completed_at::date BETWEEN $6 AND $7) GROUP BY status`, [...P, from, to]);
        const { rows: hours } = await db.query(`SELECT u.id AS user_id, u.name, COALESCE(tp.minutes,0)::int AS actual, COALESCE(est.minutes,0)::int AS estimated FROM users_p u
          LEFT JOIN (SELECT user_id, sum(minutes) AS minutes FROM time_p WHERE work_date BETWEEN $5 AND $6 AND ($1::uuid IS NULL OR team_id=$1) AND ($3::uuid[] IS NULL OR team_id = ANY($3)) GROUP BY user_id) tp ON tp.user_id=u.id
          LEFT JOIN (SELECT owner_id, sum(estimated_minutes) AS minutes FROM (${items(7)}) w WHERE due BETWEEN $5 AND $6 AND status<>'CANCELLED' GROUP BY owner_id) est ON est.owner_id=u.id
          WHERE (tp.minutes > 0 OR est.minutes > 0) AND ($2::uuid IS NULL OR u.id=$2) ORDER BY u.name`, [...base, from, to, type]);
        const { rows: trend } = await db.query(`WITH w AS (${items()}) SELECT to_char(date_trunc('week', completed_at), 'YYYY-MM-DD') AS week, count(*)::int AS completed,
          count(*) FILTER (WHERE due IS NOT NULL AND (completed_at AT TIME ZONE 'America/Lima')::date <= due)::int AS on_time FROM w WHERE status='DONE' AND completed_at >= $6::date GROUP BY 1 ORDER BY 1`, [...P, addDays(today, -7 * 12)]);
        const { rows: upcoming } = await db.query(`WITH w AS (${items()}) SELECT w.*, u.name AS owner_name FROM w LEFT JOIN users_p u ON u.id=w.owner_id WHERE w.status IN ${OPEN} AND w.due IS NOT NULL AND w.due <= $6 ORDER BY due, array_position(ARRAY['CRITICAL','HIGH','MEDIUM','LOW']::varchar[], priority) LIMIT 10`, [...P, addDays(today, 7)]);
        const { rows: workload } = await db.query(`WITH w AS (${items()}) SELECT w.owner_id AS user_id, u.name, count(*)::int AS open, COALESCE(sum(estimated_minutes) FILTER (WHERE due BETWEEN $6 AND $7),0)::int AS week_minutes,
          count(*) FILTER (WHERE due < $8)::int AS overdue FROM w LEFT JOIN users_p u ON u.id=w.owner_id WHERE w.status IN ${OPEN} GROUP BY w.owner_id, u.name ORDER BY open DESC LIMIT 15`, [...P, today, addDays(today, 6), today]);
        const { rows: heat } = await db.query(`WITH w AS (${items()}) SELECT extract(isodow FROM completed_at AT TIME ZONE 'America/Lima')::int AS dow, extract(hour FROM completed_at AT TIME ZONE 'America/Lima')::int AS hour, count(*)::int AS n FROM w WHERE status='DONE' AND completed_at::date BETWEEN $6 AND $7 GROUP BY 1,2`, [...P, from, to]);
        res.json({
          period: { from, to, prevFrom: pFrom, prevTo: pTo },
          scope: { teamId: sc.teamId, userId: sc.userId, personal: !!sc.userId && sc.userId === req.user.sub },
          kpis: {
            onTimePct: pct(cur.on_time, cur.with_due), onTimePctPrev: pct(prev.on_time, prev.with_due),
            completed: cur.completed, completedPrev: prev.completed,
            openPending: open[0].open + tasksOpen[0].n, overdue: open[0].overdue,
          },
          byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r.n])),
          hoursByPerson: hours.map((h) => ({ userId: h.user_id, name: h.name, actualHours: Math.round(h.actual / 6) / 10, estimatedHours: Math.round(h.estimated / 6) / 10, deviationPct: h.estimated ? Math.round(((h.actual - h.estimated) / h.estimated) * 100) : null })),
          weeklyTrend: trend.map((t) => ({ week: t.week, completed: t.completed, onTime: t.on_time })),
          upcoming: upcoming.map((u) => ({ kind: u.k === 'A' ? 'activity' : 'occurrence', id: u.id, code: u.code, title: u.title, ownerId: u.owner_id, ownerName: u.owner_name, due: u.due, priority: u.priority, status: u.status })),
          workload: workload.map((w) => ({ userId: w.user_id, name: w.name, open: w.open, weekHours: Math.round(w.week_minutes / 6) / 10, overdue: w.overdue })),
          heatmap: heat,
        });
      });

      // ================= Dashboard de Finanzas (E12) =================
      function finScope(req) {
        const u = req.user;
        const scope = v.enum(req.query.scope, 'scope', ['PERSONAL', 'TEAM'], { def: 'PERSONAL' });
        if (scope === 'PERSONAL') return { scope, ownerId: u.sub };
        const teamId = v.uuid(req.query.teamId, 'teamId', { required: true });
        if (!(isAdmin(u) || hasPerm(u, 'finance:read:all') || (inTeam(u, teamId) && (hasPerm(u, 'dashboard:finance:team') || hasPerm(u, 'finance:team:write'))))) throw forbidden('No tienes acceso al dashboard financiero del equipo.');
        return { scope, ownerId: teamId };
      }
      app.get('/api/v1/dashboards/finance', requireUser, async (req, res) => {
        const { scope, ownerId } = finScope(req);
        const ym = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : todayLocal().slice(0, 7);
        const currency = req.query.currency && req.query.currency !== 'ALL' ? v.enum(req.query.currency, 'currency', ['PEN', 'USD']) : null;
        const accountId = req.query.accountId || null;
        const amt = currency ? 'amount' : 'amount_pen';
        const base = `scope=$1 AND owner_id=$2 AND status NOT IN ('VOIDED','PENDING_REVIEW') AND ($3::text IS NULL OR currency=$3) AND ($4::uuid IS NULL OR account_id=$4)`;
        const B = [scope, ownerId, currency, accountId];
        const monthTotals = async (m) => (await db.query(`SELECT COALESCE(sum(${amt}) FILTER (WHERE tx_type='INCOME'),0) AS income, COALESCE(sum(${amt}) FILTER (WHERE tx_type='EXPENSE'),0) AS expense,
          count(*) FILTER (WHERE tx_type='EXPENSE')::int AS n_exp, count(*) FILTER (WHERE tx_type='EXPENSE' AND receipt_status='WITH_RECEIPT')::int AS n_rec
          FROM tx_p WHERE ${base} AND tx_date >= $5::date AND tx_date < ($5::date + interval '1 month')`, [...B, monthStart(m)])).rows[0];
        const cur = await monthTotals(ym);
        const prev = await monthTotals(prevMonth(ym));
        const [y, m] = ym.split('-').map(Number);
        const { rows: byCat } = await db.query(`SELECT parent_category_id AS id, parent_category_name AS name, parent_category_color AS color, sum(${amt}) AS total, count(*)::int AS n FROM tx_p WHERE ${base} AND tx_type='EXPENSE' AND tx_date >= $5::date AND tx_date < ($5::date + interval '1 month') GROUP BY 1,2,3 ORDER BY total DESC`, [...B, monthStart(ym)]);
        const { rows: subCat } = await db.query(`SELECT parent_category_id AS parent_id, category_id AS id, category_name AS name, category_color AS color, sum(${amt}) AS total FROM tx_p WHERE ${base} AND tx_type='EXPENSE' AND tx_date >= $5::date AND tx_date < ($5::date + interval '1 month') GROUP BY 1,2,3,4 ORDER BY total DESC`, [...B, monthStart(ym)]);
        const { rows: trend } = await db.query(`SELECT to_char(date_trunc('month', tx_date), 'YYYY-MM') AS month, COALESCE(sum(${amt}) FILTER (WHERE tx_type='INCOME'),0) AS income, COALESCE(sum(${amt}) FILTER (WHERE tx_type='EXPENSE'),0) AS expense
          FROM tx_p WHERE ${base} AND tx_date >= ($5::date - interval '11 month') AND tx_date < ($5::date + interval '1 month') GROUP BY 1 ORDER BY 1`, [...B, monthStart(ym)]);
        const months = []; for (let i = 11; i >= 0; i--) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); months.push(d.toISOString().slice(0, 7)); }
        const tm = Object.fromEntries(trend.map((t) => [t.month, t]));
        const { rows: budget } = await db.query(`SELECT b.category_id, b.name, b.color, b.planned, b.thresholds, COALESCE((SELECT sum(amount_pen) FROM tx_p t WHERE t.scope=b.scope AND t.owner_id=b.owner_id AND t.tx_type='EXPENSE' AND t.status NOT IN ('VOIDED','PENDING_REVIEW') AND t.parent_category_id=b.category_id AND t.tx_date >= $3::date AND t.tx_date < ($3::date + interval '1 month')),0) AS spent
          FROM budget_p b WHERE b.scope=$1 AND b.owner_id=$2 AND b.year=$4 AND b.month=$5 ORDER BY b.planned DESC`, [scope, ownerId, monthStart(ym), y, m]);
        const totalPlanned = budget.reduce((s, b) => s + Number(b.planned), 0);
        const totalSpentBudgeted = budget.reduce((s, b) => s + Number(b.spent), 0);
        const critical = budget.map((b) => ({ name: b.name, pct: b.planned > 0 ? Math.round((b.spent / b.planned) * 100) : 0 })).sort((a, b) => b.pct - a.pct)[0] || null;
        const { rows: latest } = await db.query(`SELECT * FROM tx_p WHERE ${base} AND tx_type='EXPENSE' ORDER BY tx_date DESC, code DESC LIMIT 6`, B);
        const { rows: top } = await db.query(`SELECT * FROM tx_p WHERE ${base} AND tx_type='EXPENSE' AND tx_date >= $5::date AND tx_date < ($5::date + interval '1 month') ORDER BY ${amt} DESC LIMIT 5`, [...B, monthStart(ym)]);
        const { rows: pend } = await db.query("SELECT count(*) FILTER (WHERE status='PENDING_REVIEW')::int AS review, count(*) FILTER (WHERE status='PENDING_SUPPORT')::int AS support FROM tx_p WHERE scope=$1 AND owner_id=$2", [scope, ownerId]);
        const balance = cur.income - cur.expense;
        const mapTx = (t) => ({ id: t.id, code: t.code, date: t.tx_date, vendor: t.vendor, description: t.description, amountPen: t.amount_pen, amount: t.amount, currency: t.currency, categoryName: t.parent_category_name, categoryColor: t.parent_category_color, categoryIcon: t.parent_category_icon, receiptStatus: t.receipt_status, status: t.status });
        res.json({
          month: ym, scope, ownerId, currency: currency || 'PEN',
          kpis: {
            income: cur.income, incomePrev: prev.income, expense: cur.expense, expensePrev: prev.expense, balance, balancePrev: prev.income - prev.expense,
            savingsRate: scope === 'PERSONAL' && cur.income > 0 ? Math.round((balance / cur.income) * 1000) / 10 : null,
            budgetConsumptionPct: totalPlanned > 0 ? Math.round((totalSpentBudgeted / totalPlanned) * 1000) / 10 : null, budgetCritical: critical,
            receiptCoveragePct: pct(cur.n_rec, cur.n_exp), expensesWithoutReceipt: cur.n_exp - cur.n_rec,
            pendingReview: pend[0].review, pendingSupport: pend[0].support,
          },
          byCategory: byCat.map((c) => ({ id: c.id, name: c.name, color: c.color, total: c.total, count: c.n, children: subCat.filter((s) => s.parent_id === c.id).map((s) => ({ id: s.id, name: s.name, color: s.color, total: s.total })) })),
          trend12: months.map((mm) => ({ month: mm, income: Number(tm[mm]?.income || 0), expense: Number(tm[mm]?.expense || 0) })),
          budgetVsActual: budget.map((b) => ({ categoryId: b.category_id, name: b.name, color: b.color, planned: b.planned, spent: b.spent, pct: b.planned > 0 ? Math.round((b.spent / b.planned) * 100) : null, thresholds: b.thresholds })),
          latest: latest.map(mapTx), topExpenses: top.map(mapTx),
        });
      });

      // ================= Búsqueda global (UC-14) =================
      app.get('/api/v1/search', requireUser, async (req, res) => {
        const q = String(req.query.q || '').trim();
        if (q.length < 2) return res.json({ items: [] });
        const u = req.user;
        const finTeams = (u.teams || []).filter((t) => isAdmin(u) || hasPerm(u, 'finance:team:write') || hasPerm(u, 'finance:read:all'));
        const { rows } = await db.query(`SELECT entity, entity_id, title, url, extra, updated_at FROM search_index WHERE (lower(title) LIKE $1 OR lower(coalesce(body,'')) LIKE $1)
          AND ( (entity IN ('activity') AND (team_id = ANY($3) OR owner_id=$2 OR $5))
             OR (entity='task' AND owner_id=$2)
             OR (entity IN ('expense','income') AND ((scope='PERSONAL' AND owner_id=$2) OR (scope='TEAM' AND (team_id = ANY($4) OR owner_id=$2)))) )
          ORDER BY (lower(title) LIKE $6) DESC, updated_at DESC LIMIT 20`, [`%${q.toLowerCase()}%`, u.sub, u.teams || [], finTeams, hasPerm(u, 'productivity:read:all'), `${q.toLowerCase()}%`]);
        res.json({ items: rows.map((r) => ({ entity: r.entity, id: r.entity_id, title: r.title, url: r.url, extra: r.extra, updatedAt: r.updated_at })) });
      });

      // ================= Exportaciones (RF-122) =================
      app.get('/api/v1/exports/:name', requireUser, async (req, res) => {
        const m = /^([a-z-]+)\.(xlsx|csv)$/.exec(req.params.name);
        if (!m) throw badRequest('EXP-001', 'Formato no soportado (xlsx o csv).');
        const [, list, fmt] = m;
        let columns; let data;
        if (list === 'transactions' || list === 'expenses' || list === 'incomes') {
          const { scope, ownerId } = finScope(req);
          const type = list === 'expenses' ? 'EXPENSE' : list === 'incomes' ? 'INCOME' : null;
          const p = [scope, ownerId, type, req.query.from || '1900-01-01', req.query.to || '2999-12-31', req.query.categoryId || null];
          if (req.query.month) { p[3] = `${req.query.month}-01`; p[4] = addDays(new Date(Date.UTC(+req.query.month.slice(0, 4), +req.query.month.slice(5, 7), 1)).toISOString().slice(0, 10), -1); }
          const { rows } = await db.query(`SELECT * FROM tx_p WHERE scope=$1 AND owner_id=$2 AND ($3::text IS NULL OR tx_type=$3) AND tx_date BETWEEN $4 AND $5 AND ($6::uuid IS NULL OR parent_category_id=$6 OR category_id=$6) AND status <> 'VOIDED' ORDER BY tx_date DESC`, p);
          columns = [['Código', 'code', 14], ['Fecha', 'tx_date', 12], ['Tipo', 'tx_type', 10], ['Categoría', 'parent_category_name', 18], ['Subcategoría', 'category_name', 18], ['Comercio', 'vendor', 22], ['Descripción', 'description', 30], ['Medio de pago', 'payment_method', 14], ['Moneda', 'currency', 8], ['Monto', 'amount', 12], ['Monto S/', 'amount_pen', 12], ['Boleta', 'receipt_status', 14], ['Estado', 'status', 16]];
          data = rows;
        } else if (list === 'activities') {
          const sc = prodScope(req);
          const { rows } = await db.query(`SELECT a.*, u.name AS owner_name FROM act_p a LEFT JOIN users_p u ON u.id=a.owner_id WHERE NOT a.archived AND ($1::uuid IS NULL OR a.team_id=$1) AND ($2::uuid IS NULL OR a.owner_id=$2) AND ($3::uuid[] IS NULL OR a.team_id = ANY($3)) ORDER BY a.code`, [sc.teamId, sc.userId, sc.teams ?? null]);
          columns = [['Código', 'code', 12], ['Título', 'title', 40], ['Tipo', 'type', 12], ['Estado', 'status', 14], ['Prioridad', 'priority', 10], ['Responsable', 'owner_name', 24], ['Proyecto', 'project_name', 20], ['Vence', 'due_date', 12], ['Completada', 'completed_at', 20], ['Esfuerzo (min)', 'estimated_minutes', 12]];
          data = rows;
        } else if (list === 'overdue') {
          const sc = prodScope(req);
          const today = todayLocal();
          const { rows } = await db.query(`SELECT x.*, u.name AS owner_name FROM (SELECT code, title, owner_id, team_id, priority, status, due_date AS due FROM act_p WHERE type='ON_DEMAND' AND NOT archived UNION ALL SELECT code, title, owner_id, team_id, priority, status, scheduled_date FROM occ_p) x
            LEFT JOIN users_p u ON u.id=x.owner_id WHERE x.status IN ${OPEN} AND x.due < $4 AND ($1::uuid IS NULL OR x.team_id=$1) AND ($2::uuid IS NULL OR x.owner_id=$2) AND ($3::uuid[] IS NULL OR x.team_id = ANY($3)) ORDER BY x.due`, [sc.teamId, sc.userId, sc.teams ?? null, today]);
          columns = [['Código', 'code', 12], ['Título', 'title', 40], ['Responsable', 'owner_name', 24], ['Prioridad', 'priority', 10], ['Estado', 'status', 14], ['Vencía', 'due', 12]];
          data = rows;
        } else if (list === 'time') {
          const sc = prodScope(req);
          const { rows } = await db.query(`SELECT t.work_date, u.name, a.code, a.title, t.minutes FROM time_p t LEFT JOIN users_p u ON u.id=t.user_id LEFT JOIN act_p a ON a.id=t.activity_id WHERE t.work_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR t.team_id=$3) AND ($4::uuid IS NULL OR t.user_id=$4) AND ($5::uuid[] IS NULL OR t.team_id = ANY($5)) ORDER BY t.work_date DESC`,
            [req.query.from || addDays(todayLocal(), -30), req.query.to || todayLocal(), sc.teamId, sc.userId, sc.teams ?? null]);
          columns = [['Fecha', 'work_date', 12], ['Persona', 'name', 24], ['Código', 'code', 12], ['Actividad', 'title', 40], ['Minutos', 'minutes', 10]];
          data = rows;
        } else throw badRequest('EXP-002', 'Listado no soportado.');
        const stamp = todayLocal();
        if (fmt === 'csv') {
          const esc = (x) => { const s = x === null || x === undefined ? '' : x instanceof Date ? x.toISOString() : String(x); return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
          const csv = '\uFEFF' + [columns.map((c) => c[0]).join(','), ...data.map((r) => columns.map((c) => esc(r[c[1]])).join(','))].join('\r\n');
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="teamhub-${list}-${stamp}.csv"`);
          return res.send(csv);
        }
        const wb = new ExcelJS.Workbook();
        wb.creator = 'TeamHub';
        const ws = wb.addWorksheet(list.charAt(0).toUpperCase() + list.slice(1));
        ws.columns = columns.map(([header, key, width]) => ({ header, key, width }));
        for (const r of data) ws.addRow(Object.fromEntries(columns.map(([, k]) => [k, r[k] instanceof Date ? r[k].toISOString().slice(0, 16).replace('T', ' ') : r[k]])));
        ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
        ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
        ws.views = [{ state: 'frozen', ySplit: 1 }];
        ws.autoFilter = { from: 'A1', to: { row: 1, column: columns.length } };
        for (const c of ['amount', 'amount_pen']) if (columns.some((x) => x[1] === c)) ws.getColumn(c).numFmt = '#,##0.00';
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="teamhub-${list}-${stamp}.xlsx"`);
        await wb.xlsx.write(res);
        res.end();
      });

      // ================= Interno: datos para el resumen diario =================
      app.get('/internal/digest/:userId', requireInternal, async (req, res) => {
        const uid = req.params.userId; const today = todayLocal();
        const { rows: o } = await db.query(`SELECT code, title, due, status FROM (SELECT code, title, owner_id, assignee_ids, status, due_date AS due FROM act_p WHERE type='ON_DEMAND' AND NOT archived UNION ALL SELECT code, title, owner_id, assignee_ids, status, scheduled_date FROM occ_p) x
          WHERE (owner_id=$1 OR $1 = ANY(assignee_ids)) AND status IN ${OPEN} AND due <= $2 ORDER BY due LIMIT 30`, [uid, today]);
        const { rows: t } = await db.query("SELECT title, due_at FROM task_p WHERE assignee_id=$1 AND status='TODO' AND due_at < ($2::date + 1) ORDER BY due_at LIMIT 30", [uid, today]);
        res.json({ overdue: o.filter((x) => x.due < today), today: o.filter((x) => x.due === today), tasks: t });
      });
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
