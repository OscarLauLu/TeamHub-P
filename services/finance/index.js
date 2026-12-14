// Finance Service: cuentas, ingresos y gastos (ámbito PERSONAL / TEAM), categorías jerárquicas, presupuestos,
// transacciones recurrentes, importación CSV/Excel, cierre de mes, tipo de cambio y sugerencia de categorías.
import multer from 'multer';
import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import rrulePkg from 'rrule';
import { bootService, requireUser, requirePerm, requireInternal, audit, notFound, badRequest, forbidden, conflict, diffObjects, isAdmin, inTeam, hasPerm, pageParams, ApiError } from '../../packages/common/http.js';
import { enqueue, idempotent } from '../../packages/common/outbox.js';
import { getSettings, invalidateSettings } from '../../packages/common/client.js';
import { v, todayLocal, addDays } from '../../packages/common/util.js';

const { rrulestr } = rrulePkg;
const SVC = 'finance';
const PAYMENT_METHODS = ['CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'TRANSFER', 'WALLET'];
const CURRENCIES = ['PEN', 'USD'];

const MIGRATIONS = `
CREATE SEQUENCE IF NOT EXISTS gst_code_seq START 1;
CREATE SEQUENCE IF NOT EXISTS ing_code_seq START 1;
CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(8) NOT NULL, owner_id uuid NOT NULL, name varchar(60) NOT NULL,
  type varchar(12) NOT NULL, currency char(3) NOT NULL DEFAULT 'PEN', opening_balance numeric(14,2) NOT NULL DEFAULT 0, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid
);
CREATE TABLE IF NOT EXISTS categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), parent_id uuid REFERENCES categories(id), owner_scope varchar(8) NOT NULL DEFAULT 'GLOBAL', owner_id uuid,
  kind varchar(7) NOT NULL, name varchar(50) NOT NULL, icon varchar(30) NOT NULL DEFAULT 'other', color char(7) NOT NULL DEFAULT '#BDC3C7',
  is_system boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true, sort_order int NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_cat_name ON categories (owner_scope, COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid), COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, lower(name));
CREATE TABLE IF NOT EXISTS recurring_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(8) NOT NULL, owner_id uuid NOT NULL, tx_type varchar(7) NOT NULL,
  template jsonb NOT NULL, rrule varchar(250) NOT NULL, start_date date NOT NULL, end_date date, next_run_on date, active boolean NOT NULL DEFAULT true,
  created_by uuid, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(12) NOT NULL UNIQUE,
  tx_type varchar(7) NOT NULL CHECK (tx_type IN ('EXPENSE','INCOME')),
  owner_scope varchar(8) NOT NULL CHECK (owner_scope IN ('PERSONAL','TEAM')),
  owner_id uuid NOT NULL,
  account_id uuid REFERENCES accounts(id),
  category_id uuid NOT NULL REFERENCES categories(id),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  currency char(3) NOT NULL DEFAULT 'PEN',
  exchange_rate numeric(10,4) NOT NULL DEFAULT 1,
  amount_pen numeric(14,2) NOT NULL,
  tx_date date NOT NULL,
  description varchar(250),
  vendor varchar(120), vendor_ruc char(11),
  payment_method varchar(12),
  income_source varchar(40), payer varchar(120),
  receipt_status varchar(16) NOT NULL DEFAULT 'NONE',
  status varchar(18) NOT NULL DEFAULT 'CONFIRMED',
  void_reason varchar(300),
  recurring_id uuid REFERENCES recurring_templates(id) ON DELETE SET NULL,
  import_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL,
  updated_at timestamptz, updated_by uuid, version int NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_tx_owner_date ON transactions (owner_scope, owner_id, tx_date DESC);
CREATE INDEX IF NOT EXISTS ix_tx_cat ON transactions (category_id, tx_date);
CREATE TABLE IF NOT EXISTS transaction_receipts (transaction_id uuid REFERENCES transactions(id) ON DELETE CASCADE, receipt_id uuid NOT NULL, PRIMARY KEY (transaction_id, receipt_id));
CREATE TABLE IF NOT EXISTS budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(8) NOT NULL, owner_id uuid NOT NULL, year smallint NOT NULL, month smallint NOT NULL,
  currency char(3) NOT NULL DEFAULT 'PEN', status varchar(10) NOT NULL DEFAULT 'ACTIVE', expected_income numeric(14,2),
  updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid, UNIQUE (owner_scope, owner_id, year, month)
);
CREATE TABLE IF NOT EXISTS budget_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), budget_id uuid NOT NULL REFERENCES budgets(id) ON DELETE CASCADE, category_id uuid NOT NULL REFERENCES categories(id),
  planned numeric(14,2) NOT NULL CHECK (planned >= 0), thresholds smallint[] NOT NULL DEFAULT '{80,100}', UNIQUE (budget_id, category_id)
);
CREATE TABLE IF NOT EXISTS exchange_rates (rate_date date NOT NULL, from_ccy char(3) NOT NULL, to_ccy char(3) NOT NULL, rate numeric(10,4) NOT NULL CHECK (rate > 0), source varchar(20) NOT NULL DEFAULT 'MANUAL', PRIMARY KEY (rate_date, from_ccy, to_ccy));
CREATE TABLE IF NOT EXISTS periods (team_id uuid NOT NULL, year smallint NOT NULL, month smallint NOT NULL, status varchar(8) NOT NULL DEFAULT 'OPEN', closed_by uuid, closed_at timestamptz, PRIMARY KEY (team_id, year, month));
CREATE TABLE IF NOT EXISTS imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_scope varchar(8) NOT NULL, owner_id uuid NOT NULL, created_by uuid NOT NULL, file_name varchar(200),
  headers jsonb NOT NULL, rows jsonb NOT NULL, status varchar(10) NOT NULL DEFAULT 'PREVIEW', result jsonb, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS vendor_memory (owner_id uuid NOT NULL, vendor_key varchar(120) NOT NULL, category_id uuid NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (owner_id, vendor_key));
`;

// Datos semilla (sección 4.4)
const SEED = [
  ['EXPENSE', 'Alimentación', 'food', '#E67E22', ['Supermercado', 'Restaurantes', 'Delivery', 'Cafetería']],
  ['EXPENSE', 'Transporte', 'transport', '#2980B9', ['Taxi / apps', 'Transporte público', 'Combustible', 'Estacionamiento', 'Peajes']],
  ['EXPENSE', 'Ocio', 'leisure', '#8E44AD', ['Cine y eventos', 'Streaming', 'Viajes', 'Deportes', 'Salidas']],
  ['EXPENSE', 'Vivienda', 'home', '#16A085', ['Alquiler', 'Mantenimiento', 'Hogar']],
  ['EXPENSE', 'Servicios', 'services', '#7F8C8D', ['Luz', 'Agua', 'Internet', 'Telefonía', 'Gas']],
  ['EXPENSE', 'Salud', 'health', '#C0392B', ['Farmacia', 'Consultas', 'Seguro', 'Gimnasio']],
  ['EXPENSE', 'Educación', 'education', '#2C3E50', ['Cursos', 'Libros', 'Certificaciones']],
  ['EXPENSE', 'Compras', 'shopping', '#D35400', ['Ropa', 'Tecnología', 'Regalos']],
  ['EXPENSE', 'Trabajo / Oficina', 'work', '#34495E', ['Útiles', 'Software', 'Movilidad laboral', 'Viáticos']],
  ['EXPENSE', 'Financieros', 'finance', '#7D3C98', ['Comisiones', 'Intereses', 'Impuestos']],
  ['EXPENSE', 'Otros', 'other', '#BDC3C7', []],
  ['INCOME', 'Sueldo', 'salary', '#2E7D32', []],
  ['INCOME', 'Honorarios', 'fees', '#43A047', []],
  ['INCOME', 'Reembolsos', 'refund', '#66BB6A', []],
  ['INCOME', 'Bonos', 'bonus', '#00897B', []],
  ['INCOME', 'Otros ingresos', 'income', '#81C784', []],
];

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

export async function start() {
  return bootService({
    name: SVC, schema: 'fin', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      await seedCategories(db);

      // ================= helpers de autorización por ámbito =================
      function resolveScope(req, src = req.body) {
        const scope = v.enum(src.scope ?? req.query.scope, 'scope', ['PERSONAL', 'TEAM'], { def: 'PERSONAL' });
        if (scope === 'PERSONAL') return { scope, ownerId: req.user.sub };
        const teamId = v.uuid(src.teamId ?? req.query.teamId, 'teamId', { required: true });
        return { scope, ownerId: teamId };
      }
      const teamFull = (u, teamId) => isAdmin(u) || (inTeam(u, teamId) && hasPerm(u, 'finance:team:write'));
      const teamRead = (u, teamId) => teamFull(u, teamId) || hasPerm(u, 'finance:read:all');
      function assertWrite(u, scope, ownerId) {
        if (scope === 'PERSONAL') { if (ownerId !== u.sub) throw notFound('Transacción'); return 'FULL'; }
        if (teamFull(u, ownerId)) return 'FULL';
        if (inTeam(u, ownerId) && hasPerm(u, 'finance:team:create')) return 'CREATE';
        throw forbidden('No tienes permisos sobre las finanzas de este equipo.');
      }
      function canReadTx(u, t) {
        if (t.ownerScope === 'PERSONAL') return t.ownerId === u.sub; // RN-13: nadie más ve finanzas personales
        return teamRead(u, t.ownerId) || t.createdBy === u.sub;
      }

      // ================= Categorías =================
      const CAT_SELECT = `SELECT c.*, p.name AS parent_name, p.color AS parent_color, p.icon AS parent_icon FROM categories c LEFT JOIN categories p ON p.id=c.parent_id`;
      const mapCat = (c) => c && ({ id: c.id, parentId: c.parent_id, parentName: c.parent_name, ownerScope: c.owner_scope, ownerId: c.owner_id, kind: c.kind, name: c.name, icon: c.icon || c.parent_icon, color: c.color, isSystem: c.is_system, active: c.active, sortOrder: c.sort_order });
      const getCat = async (q, id) => mapCat((await q.query(`${CAT_SELECT} WHERE c.id=$1`, [id])).rows[0]);
      const visibleCat = (u, t) => `(c.owner_scope='GLOBAL' OR (c.owner_scope='PERSONAL' AND c.owner_id=$${u}) OR (c.owner_scope='TEAM' AND c.owner_id = ANY($${t})))`;
      const visibleCatCond = visibleCat(1, 2);
      async function catInfo(q, categoryId) {
        const c = await getCat(q, categoryId);
        if (!c) return null;
        const top = c.parentId ? await getCat(q, c.parentId) : c;
        return { categoryId: c.id, categoryName: c.name, categoryColor: c.color, categoryIcon: c.icon, parentCategoryId: top.id, parentCategoryName: top.name, parentCategoryColor: top.color, parentCategoryIcon: top.icon };
      }

      app.get('/api/v1/categories', requireUser, async (req, res) => {
        const kind = req.query.kind ? v.enum(req.query.kind, 'kind', ['EXPENSE', 'INCOME']) : null;
        const { rows } = await db.query(`${CAT_SELECT} WHERE ${visibleCatCond} AND ($3::text IS NULL OR c.kind=$3) AND ($4::boolean OR c.active) ORDER BY c.kind, COALESCE(p.sort_order, c.sort_order), COALESCE(p.name, c.name), c.parent_id NULLS FIRST, c.name`, [req.user.sub, req.user.teams || [], kind, req.query.includeInactive === 'true']);
        const { rows: usage } = await db.query("SELECT category_id, count(*)::int AS n FROM transactions WHERE ((owner_scope='PERSONAL' AND owner_id=$1) OR created_by=$1) AND tx_date >= $2 GROUP BY category_id", [req.user.sub, addDays(todayLocal(), -90)]);
        const use = Object.fromEntries(usage.map((u) => [u.category_id, u.n]));
        res.json({ items: rows.map((r) => ({ ...mapCat(r), usage: use[r.id] || 0 })) });
      });
      app.get('/api/v1/categories/suggest', requireUser, async (req, res) => {
        const key = String(req.query.vendor || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 120);
        if (key.length < 2) return res.json({ categoryId: null });
        const { rows } = await db.query('SELECT category_id FROM vendor_memory WHERE owner_id=$1 AND (vendor_key=$2 OR vendor_key LIKE $3) ORDER BY (vendor_key=$2) DESC, updated_at DESC LIMIT 1', [req.user.sub, key, `${key}%`]);
        res.json({ categoryId: rows[0]?.category_id || null });
      });
      app.post('/api/v1/categories', requireUser, async (req, res) => {
        const ownerScope = v.enum(req.body.ownerScope, 'ownerScope', ['GLOBAL', 'TEAM', 'PERSONAL'], { def: 'PERSONAL' });
        const kind = v.enum(req.body.kind, 'kind', ['EXPENSE', 'INCOME'], { required: true });
        const parentId = v.uuid(req.body.parentId, 'parentId');
        let ownerId = null;
        if (ownerScope === 'GLOBAL' && !isAdmin(req.user)) throw forbidden('Solo el administrador crea categorías globales.');
        if (ownerScope === 'TEAM') { ownerId = v.uuid(req.body.teamId, 'teamId', { required: true }); if (!(isAdmin(req.user) || (inTeam(req.user, ownerId) && hasPerm(req.user, 'finance:category:manage')))) throw forbidden(); }
        if (ownerScope === 'PERSONAL') { ownerId = req.user.sub; if (!parentId) throw badRequest('CAT-001', 'Las categorías personales se crean como subcategorías.'); }
        if (parentId) { const p = await getCat(db, parentId); if (!p || p.parentId) throw badRequest('CAT-002', 'Máximo 2 niveles de categorías.'); if (p.kind !== kind) throw badRequest('CAT-003', 'La subcategoría debe ser del mismo tipo.'); }
        try {
          const c = await db.tx(async (q) => {
            const { rows } = await q.query('INSERT INTO categories (parent_id, owner_scope, owner_id, kind, name, icon, color) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [parentId, ownerScope, ownerId, kind, v.str(req.body.name, 'name', { required: true, max: 50 }), req.body.icon || 'other', /^#[0-9A-F]{6}$/i.test(req.body.color || '') ? req.body.color : '#7F8C8D']);
            await audit(q, SVC, req, 'category', rows[0].id, 'CREATE', { name: req.body.name, ownerScope });
            return getCat(q, rows[0].id);
          });
          res.status(201).json(c);
        } catch (e) { if (e.code === '23505' || /unique/i.test(e.message)) throw conflict('CAT-004', 'Ya existe una categoría con ese nombre.'); throw e; }
      });
      async function assertCatManage(u, c) {
        if (c.isSystem && !isAdmin(u)) throw forbidden('Las categorías del sistema solo las edita el administrador.');
        if (c.ownerScope === 'GLOBAL' && !isAdmin(u)) throw forbidden();
        if (c.ownerScope === 'TEAM' && !(isAdmin(u) || (inTeam(u, c.ownerId) && hasPerm(u, 'finance:category:manage')))) throw forbidden();
        if (c.ownerScope === 'PERSONAL' && c.ownerId !== u.sub) throw notFound('Categoría');
      }
      app.patch('/api/v1/categories/:id', requireUser, async (req, res) => {
        const c = await getCat(db, req.params.id);
        if (!c) throw notFound('Categoría');
        await assertCatManage(req.user, c);
        await db.tx(async (q) => {
          await q.query('UPDATE categories SET name=$2, color=$3, icon=$4, active=$5 WHERE id=$1', [c.id, v.str(req.body.name ?? c.name, 'name', { max: 50 }), req.body.color || c.color, req.body.icon || c.icon, req.body.active ?? c.active]);
          await audit(q, SVC, req, 'category', c.id, 'UPDATE', diffObjects(c, req.body, ['name', 'color', 'icon', 'active']));
        });
        res.json(await getCat(db, c.id));
      });
      app.post('/api/v1/categories/:id/merge', requireUser, async (req, res) => {
        const src = await getCat(db, req.params.id);
        const dst = await getCat(db, v.uuid(req.body.targetId, 'targetId', { required: true }));
        if (!src || !dst) throw notFound('Categoría');
        if (src.id === dst.id || src.kind !== dst.kind) throw badRequest('CAT-005', 'Elige una categoría destino distinta y del mismo tipo.');
        await assertCatManage(req.user, src);
        const n = await db.tx(async (q) => {
          const own = src.ownerScope === 'PERSONAL' ? 'AND created_by=$3' : '';
          const params = [src.id, dst.id]; if (own) params.push(req.user.sub);
          const { rows } = await q.query(`UPDATE transactions SET category_id=$2, updated_at=now() WHERE category_id=$1 ${own} RETURNING id`, params);
          await q.query('UPDATE categories SET parent_id=$2 WHERE parent_id=$1', [src.id, dst.parentId || dst.id]);
          await q.query('UPDATE budget_lines bl SET category_id=$2 WHERE category_id=$1 AND NOT EXISTS (SELECT 1 FROM budget_lines x WHERE x.budget_id=bl.budget_id AND x.category_id=$2)', [src.id, dst.id]);
          await q.query('DELETE FROM budget_lines WHERE category_id=$1', [src.id]);
          await q.query('UPDATE categories SET active=false WHERE id=$1', [src.id]);
          for (const r of rows) await publishTx(q, r.id, 'updated');
          await audit(q, SVC, req, 'category', src.id, 'MERGE', { into: dst.name, moved: rows.length });
          return rows.length;
        });
        res.json({ moved: n });
      });
      app.delete('/api/v1/categories/:id', requireUser, async (req, res) => {
        const c = await getCat(db, req.params.id);
        if (!c) throw notFound('Categoría');
        await assertCatManage(req.user, c);
        const { rows } = await db.query('SELECT (SELECT count(*) FROM transactions WHERE category_id=$1)::int + (SELECT count(*) FROM categories WHERE parent_id=$1)::int AS n', [c.id]);
        await db.tx(async (q) => {
          if (rows[0].n > 0) await q.query('UPDATE categories SET active=false WHERE id=$1', [c.id]); // RN-11
          else await q.query('DELETE FROM categories WHERE id=$1', [c.id]);
          await audit(q, SVC, req, 'category', c.id, rows[0].n > 0 ? 'DEACTIVATE' : 'DELETE');
        });
        res.json({ deactivated: rows[0].n > 0 });
      });

      // ================= Cuentas =================
      async function ensureDefaultAccount(userId, q = db) {
        const { rows } = await q.query("SELECT 1 FROM accounts WHERE owner_scope='PERSONAL' AND owner_id=$1 LIMIT 1", [userId]);
        if (!rows.length) await q.query("INSERT INTO accounts (owner_scope, owner_id, name, type, currency, created_by) VALUES ('PERSONAL',$1,'Efectivo','CASH','PEN',$1)", [userId]);
      }
      app.get('/api/v1/accounts', requireUser, async (req, res) => {
        await ensureDefaultAccount(req.user.sub);
        const teams = (req.user.teams || []).filter((t) => teamRead(req.user, t) || hasPerm(req.user, 'finance:team:create'));
        const { rows } = await db.query(`SELECT a.*, a.opening_balance + COALESCE((SELECT sum(CASE WHEN t.tx_type='INCOME' THEN t.amount ELSE -t.amount END) FROM transactions t WHERE t.account_id=a.id AND t.status NOT IN ('VOIDED','PENDING_REVIEW')),0) AS balance
          FROM accounts a WHERE ((a.owner_scope='PERSONAL' AND a.owner_id=$1) OR (a.owner_scope='TEAM' AND a.owner_id = ANY($2))) AND ($3::boolean OR a.active) ORDER BY a.owner_scope, a.name`, [req.user.sub, teams, req.query.includeInactive === 'true']);
        res.json({ items: rows.map((a) => ({ id: a.id, ownerScope: a.owner_scope, ownerId: a.owner_id, name: a.name, type: a.type, currency: a.currency, openingBalance: a.opening_balance, balance: a.balance, active: a.active })) });
      });
      app.post('/api/v1/accounts', requireUser, async (req, res) => {
        const { scope, ownerId } = resolveScope(req);
        if (scope === 'TEAM' && !teamFull(req.user, ownerId)) throw forbidden();
        const { rows } = await db.query('INSERT INTO accounts (owner_scope, owner_id, name, type, currency, opening_balance, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [
          scope, ownerId, v.str(req.body.name, 'name', { required: true, max: 60 }), v.enum(req.body.type, 'type', ['CASH', 'BANK', 'CREDIT_CARD', 'WALLET'], { required: true }),
          v.enum(req.body.currency, 'currency', CURRENCIES, { def: 'PEN' }), v.num(req.body.openingBalance, 'openingBalance') || 0, req.user.sub]);
        res.status(201).json({ id: rows[0].id });
      });
      app.patch('/api/v1/accounts/:id', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT * FROM accounts WHERE id=$1', [req.params.id]);
        const a = rows[0];
        if (!a) throw notFound('Cuenta');
        if (a.owner_scope === 'PERSONAL' ? a.owner_id !== req.user.sub : !teamFull(req.user, a.owner_id)) throw forbidden();
        await db.query('UPDATE accounts SET name=$2, active=$3, opening_balance=$4 WHERE id=$1', [a.id, v.str(req.body.name ?? a.name, 'name', { max: 60 }), req.body.active ?? a.active, req.body.openingBalance ?? a.opening_balance]);
        res.json({ ok: true });
      });

      // ================= Transacciones =================
      const TX_SELECT = `SELECT t.*, c.name AS category_name, c.color AS category_color, c.icon AS category_icon, c.parent_id AS category_parent_id,
        p.name AS parent_name, p.color AS parent_color, p.icon AS parent_icon, a.name AS account_name,
        COALESCE((SELECT array_agg(receipt_id) FROM transaction_receipts r WHERE r.transaction_id=t.id), '{}') AS receipt_ids
        FROM transactions t JOIN categories c ON c.id=t.category_id LEFT JOIN categories p ON p.id=c.parent_id LEFT JOIN accounts a ON a.id=t.account_id`;
      const mapTx = (r) => r && ({
        id: r.id, code: r.code, txType: r.tx_type, ownerScope: r.owner_scope, ownerId: r.owner_id, accountId: r.account_id, accountName: r.account_name,
        categoryId: r.category_id, categoryName: r.category_name, categoryColor: r.category_color, categoryIcon: r.category_icon || r.parent_icon,
        parentCategoryId: r.category_parent_id || r.category_id, parentCategoryName: r.parent_name || r.category_name, parentCategoryColor: r.parent_color || r.category_color, parentCategoryIcon: r.parent_icon || r.category_icon,
        amount: r.amount, currency: r.currency, exchangeRate: r.exchange_rate, amountPen: r.amount_pen, date: r.tx_date, description: r.description,
        vendor: r.vendor, vendorRuc: r.vendor_ruc, paymentMethod: r.payment_method, incomeSource: r.income_source, payer: r.payer,
        receiptStatus: r.receipt_status, receiptIds: r.receipt_ids || [], status: r.status, voidReason: r.void_reason, recurringId: r.recurring_id,
        createdAt: r.created_at, createdBy: r.created_by, updatedAt: r.updated_at, version: r.version,
      });
      const getTx = async (q, id) => mapTx((await q.query(`${TX_SELECT} WHERE t.id=$1`, [id])).rows[0]);
      async function publishTx(q, id, action) {
        const t = await getTx(q, id);
        if (!t) return null;
        await enqueue(q, SVC, `${t.txType === 'EXPENSE' ? 'expense' : 'income'}.${action}`, t, t.id);
        return t;
      }
      async function periodClosed(q, scope, ownerId, date) {
        if (scope !== 'TEAM' || !date) return false;
        const { rows } = await q.query("SELECT 1 FROM periods WHERE team_id=$1 AND year=$2 AND month=$3 AND status='CLOSED'", [ownerId, +date.slice(0, 4), +date.slice(5, 7)]);
        return rows.length > 0;
      }
      async function rateFor(q, date, currency, provided) {
        if (currency === 'PEN') return 1;
        if (provided) {
          await q.query("INSERT INTO exchange_rates (rate_date, from_ccy, to_ccy, rate, source) VALUES ($1,$2,'PEN',$3,'MANUAL') ON CONFLICT DO NOTHING", [date, currency, provided]);
          return provided;
        }
        const { rows } = await q.query("SELECT rate FROM exchange_rates WHERE from_ccy=$1 AND to_ccy='PEN' AND rate_date <= $2 AND rate_date >= $2::date - 3 ORDER BY rate_date DESC LIMIT 1", [currency, date]);
        if (!rows[0]) throw badRequest('FIN-003', 'No hay tipo de cambio para la fecha; ingrésalo manualmente.', { field: 'exchangeRate' });
        return rows[0].rate;
      }
      function decideStatus(access, txType, scope, amountPen, hasReceipts, s) {
        if (scope === 'PERSONAL') return 'CONFIRMED';
        if (access === 'CREATE') return 'PENDING_REVIEW';
        if (txType === 'EXPENSE' && amountPen > s.teamExpenseReceiptThreshold && !hasReceipts) return 'PENDING_SUPPORT'; // RN-08
        return 'CONFIRMED';
      }
      async function budgetInfo(q, t) {
        if (t.txType !== 'EXPENSE') return null;
        const y = +t.date.slice(0, 4); const m = +t.date.slice(5, 7);
        const { rows } = await q.query(`SELECT bl.planned FROM budget_lines bl JOIN budgets b ON b.id=bl.budget_id WHERE b.owner_scope=$1 AND b.owner_id=$2 AND b.year=$3 AND b.month=$4 AND bl.category_id=$5`, [t.ownerScope, t.ownerId, y, m, t.parentCategoryId]);
        if (!rows[0]) return null;
        const { rows: sp } = await q.query(`SELECT COALESCE(sum(t.amount_pen),0) AS spent FROM transactions t JOIN categories c ON c.id=t.category_id WHERE t.owner_scope=$1 AND t.owner_id=$2 AND t.tx_type='EXPENSE' AND t.status NOT IN ('VOIDED','PENDING_REVIEW')
          AND date_part('year', t.tx_date)=$3 AND date_part('month', t.tx_date)=$4 AND (c.id=$5 OR c.parent_id=$5)`, [t.ownerScope, t.ownerId, y, m, t.parentCategoryId]);
        return { category: t.parentCategoryName, planned: rows[0].planned, spent: sp[0].spent, consumption: rows[0].planned > 0 ? Math.round((sp[0].spent / rows[0].planned) * 1000) / 1000 : null };
      }

      async function readTxBody(q, req, txType, cur = null) {
        const b = req.body;
        const { scope, ownerId } = cur ? { scope: cur.ownerScope, ownerId: cur.ownerId } : resolveScope(req);
        const amount = v.num(b.amount ?? cur?.amount, 'amount', { required: true });
        if (!(amount > 0)) throw badRequest('FIN-001', 'El monto debe ser mayor a 0.', { field: 'amount' });
        const date = v.date(b.date ?? cur?.date, 'date') || todayLocal();
        if (date > addDays(todayLocal(), 30)) throw badRequest('FIN-004', 'La fecha no puede ser mayor a 30 días en el futuro (RN-07).', { field: 'date' });
        const currency = v.enum(b.currency ?? cur?.currency, 'currency', CURRENCIES, { def: 'PEN' });
        const categoryId = v.uuid(b.categoryId ?? cur?.categoryId, 'categoryId', { required: true });
        const { rows: cr } = await q.query(`SELECT c.* FROM categories c WHERE c.id=$1 AND c.active AND ${visibleCat(2, 3)}`, [categoryId, req.user.sub, req.user.teams || []]);
        if (!cr[0]) throw badRequest('FIN-005', 'Categoría inválida.', { field: 'categoryId' });
        if (cr[0].kind !== txType) throw badRequest('FIN-006', `La categoría no corresponde a ${txType === 'EXPENSE' ? 'gastos' : 'ingresos'}.`, { field: 'categoryId' });
        let accountId = v.uuid(b.accountId !== undefined ? b.accountId : cur?.accountId, 'accountId');
        if (accountId) {
          const { rows: ac } = await q.query('SELECT owner_scope, owner_id FROM accounts WHERE id=$1', [accountId]);
          if (!ac[0] || ac[0].owner_scope !== scope || ac[0].owner_id !== ownerId) throw badRequest('FIN-007', 'La cuenta no corresponde al ámbito seleccionado.', { field: 'accountId' });
        } else if (scope === 'PERSONAL') {
          await ensureDefaultAccount(req.user.sub, q);
          accountId = (await q.query("SELECT id FROM accounts WHERE owner_scope='PERSONAL' AND owner_id=$1 AND active ORDER BY created_at LIMIT 1", [req.user.sub])).rows[0]?.id || null;
        }
        const exchangeRate = await rateFor(q, date, currency, v.num(b.exchangeRate, 'exchangeRate', { min: 0.0001, max: 100000 }) ?? (cur && cur.currency === currency && cur.date === date ? cur.exchangeRate : null));
        const vendorRuc = v.str(b.vendorRuc !== undefined ? b.vendorRuc : cur?.vendorRuc, 'vendorRuc', { max: 11 });
        if (vendorRuc && !/^\d{11}$/.test(vendorRuc)) throw badRequest('FIN-008', 'El RUC debe tener 11 dígitos.', { field: 'vendorRuc' });
        return {
          scope, ownerId, amount: Math.round(amount * 100) / 100, currency, exchangeRate, amountPen: Math.round(amount * exchangeRate * 100) / 100, date, categoryId, accountId,
          description: v.str(b.description !== undefined ? b.description : cur?.description, 'description', { max: 250 }),
          vendor: txType === 'EXPENSE' ? v.str(b.vendor !== undefined ? b.vendor : cur?.vendor, 'vendor', { max: 120 }) : null,
          vendorRuc: txType === 'EXPENSE' ? vendorRuc : null,
          paymentMethod: txType === 'EXPENSE' ? v.enum(b.paymentMethod ?? cur?.paymentMethod, 'paymentMethod', PAYMENT_METHODS, { def: 'CASH' }) : null,
          incomeSource: txType === 'INCOME' ? v.str(b.incomeSource ?? cur?.incomeSource, 'incomeSource', { max: 40 }) : null,
          payer: txType === 'INCOME' ? v.str(b.payer !== undefined ? b.payer : cur?.payer, 'payer', { max: 120 }) : null,
          receiptIds: Array.isArray(b.receiptIds) ? b.receiptIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x)) : null,
        };
      }

      async function createTx(q, req, txType, opts = {}) {
        const s = opts.settings || (await getSettings());
        const f = await readTxBody(q, req, txType);
        const access = opts.access || assertWrite(req.user, f.scope, f.ownerId);
        if (await periodClosed(q, f.scope, f.ownerId, f.date)) throw conflict('FIN-002', 'El mes está cerrado.');
        const hasReceipts = (f.receiptIds || []).length > 0;
        const status = decideStatus(access, txType, f.scope, f.amountPen, hasReceipts, s);
        const seq = txType === 'EXPENSE' ? 'gst_code_seq' : 'ing_code_seq';
        const { rows: n } = await q.query(`SELECT nextval('${seq}') AS n`);
        const code = `${txType === 'EXPENSE' ? 'GST' : 'ING'}-${String(n[0].n).padStart(6, '0')}`;
        const { rows } = await q.query(`INSERT INTO transactions (code, tx_type, owner_scope, owner_id, account_id, category_id, amount, currency, exchange_rate, amount_pen, tx_date, description, vendor, vendor_ruc, payment_method, income_source, payer, receipt_status, status, recurring_id, import_id, created_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
        [code, txType, f.scope, f.ownerId, f.accountId, f.categoryId, f.amount, f.currency, f.exchangeRate, f.amountPen, f.date, f.description, f.vendor, f.vendorRuc, f.paymentMethod, f.incomeSource, f.payer,
          txType === 'EXPENSE' ? (hasReceipts ? 'WITH_RECEIPT' : 'NONE') : 'NOT_REQUIRED', status, opts.recurringId || null, opts.importId || null, req.user.sub]);
        const id = rows[0].id;
        for (const r of f.receiptIds || []) await q.query('INSERT INTO transaction_receipts VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, r]);
        if (f.vendor) await q.query('INSERT INTO vendor_memory (owner_id, vendor_key, category_id) VALUES ($1,$2,$3) ON CONFLICT (owner_id, vendor_key) DO UPDATE SET category_id=$3, updated_at=now()', [req.user.sub, f.vendor.toLowerCase().replace(/\s+/g, ' ').slice(0, 120), f.categoryId]);
        await audit(q, SVC, req, 'transaction', id, 'CREATE', { code, amount: f.amount, currency: f.currency, scope: f.scope });
        const t = await publishTx(q, id, 'created');
        if (status === 'PENDING_REVIEW') await enqueue(q, SVC, 'transaction.pending_review', { transactionId: id, code, teamId: f.ownerId, amountPen: f.amountPen, by: req.user.name }, id);
        if (req.body.repeat && !opts.recurringId) {
          const day = +f.date.slice(8, 10);
          const rule = req.body.repeat === 'MONTHLY' ? `FREQ=MONTHLY;BYMONTHDAY=${day > 28 ? -1 : day}` : req.body.repeat === 'WEEKLY' ? 'FREQ=WEEKLY' : String(req.body.repeat);
          const tpl = { scope: f.scope, teamId: f.scope === 'TEAM' ? f.ownerId : undefined, amount: f.amount, currency: f.currency, categoryId: f.categoryId, accountId: f.accountId, description: f.description, vendor: f.vendor, vendorRuc: f.vendorRuc, paymentMethod: f.paymentMethod, incomeSource: f.incomeSource, payer: f.payer };
          const next = nextRun(rule, f.date, f.date);
          const { rows: rt } = await q.query('INSERT INTO recurring_templates (owner_scope, owner_id, tx_type, template, rrule, start_date, next_run_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [f.scope, f.ownerId, txType, JSON.stringify(tpl), rule, f.date, next, req.user.sub]);
          await q.query('UPDATE transactions SET recurring_id=$2 WHERE id=$1', [id, rt[0].id]);
        }
        return t;
      }

      const listHandler = (presetType) => async (req, res) => {
        const u = req.user;
        const txType = presetType || (req.query.type ? v.enum(req.query.type, 'type', ['EXPENSE', 'INCOME']) : null);
        const scope = v.enum(req.query.scope, 'scope', ['PERSONAL', 'TEAM'], { def: 'PERSONAL' });
        const p = [];
        const where = [];
        const add = (cond, val) => { p.push(val); where.push(cond.replace(/\$\?/g, `$${p.length}`)); };
        if (scope === 'PERSONAL') { add("t.owner_scope='PERSONAL' AND t.owner_id=$?", u.sub); }
        else {
          const teamId = v.uuid(req.query.teamId, 'teamId', { required: true });
          if (teamRead(u, teamId)) add("t.owner_scope='TEAM' AND t.owner_id=$?", teamId);
          else if (inTeam(u, teamId)) { add("t.owner_scope='TEAM' AND t.owner_id=$?", teamId); add('t.created_by=$?', u.sub); }
          else throw forbidden();
        }
        if (txType) add('t.tx_type=$?', txType);
        if (req.query.month) { const [y, m] = String(req.query.month).split('-').map(Number); add('t.tx_date >= $?::date', `${y}-${String(m).padStart(2, '0')}-01`); add("t.tx_date < ($?::date + interval '1 month')", `${y}-${String(m).padStart(2, '0')}-01`); }
        if (req.query.from) add('t.tx_date >= $?', v.date(req.query.from, 'from'));
        if (req.query.to) add('t.tx_date <= $?', v.date(req.query.to, 'to'));
        if (req.query.categoryId) add('(t.category_id=$? OR c.parent_id=$?)', req.query.categoryId);
        if (req.query.accountId) add('t.account_id=$?', req.query.accountId);
        if (req.query.paymentMethod) add('t.payment_method=$?', req.query.paymentMethod);
        if (req.query.currency) add('t.currency=$?', req.query.currency);
        if (req.query.hasReceipt === 'true') where.push("t.receipt_status='WITH_RECEIPT'");
        if (req.query.hasReceipt === 'false') where.push("t.tx_type='EXPENSE' AND t.receipt_status='NONE' AND t.status <> 'VOIDED'");
        if (req.query.status) add('t.status = ANY($?)', String(req.query.status).split(','));
        else if (req.query.includeVoided !== 'true') where.push("t.status <> 'VOIDED'");
        if (req.query.q) add("(lower(coalesce(t.description,'') || ' ' || coalesce(t.vendor,'') || ' ' || t.code || ' ' || coalesce(t.payer,'')) LIKE $?)", `%${String(req.query.q).toLowerCase()}%`);
        const { limit, offset, next } = pageParams(req, 50, 500);
        const sort = { date: 't.tx_date DESC, t.created_at DESC', '-date': 't.tx_date ASC, t.created_at ASC', amount: 't.amount_pen DESC', '-amount': 't.amount_pen ASC', category: 'c.name, t.tx_date DESC' }[req.query.sort || 'date'] || 't.tx_date DESC';
        const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
        const { rows } = await db.query(`${TX_SELECT} ${w} ORDER BY ${sort} LIMIT ${limit} OFFSET ${offset}`, p);
        const { rows: tot } = await db.query(`SELECT count(*)::int AS n, COALESCE(sum(CASE WHEN t.status NOT IN ('VOIDED','PENDING_REVIEW') THEN t.amount_pen ELSE 0 END),0) AS total FROM transactions t JOIN categories c ON c.id=t.category_id ${w}`, p);
        res.json({ items: rows.map(mapTx), total: tot[0].n, sumPen: tot[0].total, nextCursor: next(rows.length) });
      };
      app.get('/api/v1/transactions', requireUser, listHandler(null));
      app.get('/api/v1/expenses', requireUser, listHandler('EXPENSE'));
      app.get('/api/v1/incomes', requireUser, listHandler('INCOME'));

      for (const [path, txType] of [['expenses', 'EXPENSE'], ['incomes', 'INCOME']]) {
        app.post(`/api/v1/${path}`, requirePerm('finance:transaction:write', 'finance:team:create', 'finance:team:write'), async (req, res) => {
          const settings = await getSettings();
          const t = await db.tx((q) => createTx(q, req, txType, { settings }));
          res.status(201).json({ ...t, budget: await budgetInfo(db, t) });
        });
      }

      app.get('/api/v1/transactions/:id', requireUser, async (req, res) => {
        const t = await getTx(db, v.uuid(req.params.id, 'id', { required: true }));
        if (!t || !canReadTx(req.user, t)) throw notFound('Transacción');
        res.json(t);
      });
      const updateHandler = async (req, res) => {
        const cur = await getTx(db, v.uuid(req.params.id, 'id', { required: true }));
        if (!cur || !canReadTx(req.user, cur)) throw notFound('Transacción');
        const access = assertWrite(req.user, cur.ownerScope, cur.ownerId);
        if (access === 'CREATE' && !(cur.createdBy === req.user.sub && cur.status === 'PENDING_REVIEW')) throw forbidden('Solo puedes editar tus registros pendientes de revisión.');
        if (cur.status === 'VOIDED') throw conflict('FIN-009', 'La transacción está anulada.');
        if (req.body.version && Number(req.body.version) !== cur.version) throw conflict('GEN-409', 'El registro fue modificado por otra persona. Recarga para ver los cambios.');
        const settings = await getSettings();
        const t = await db.tx(async (q) => {
          const f = await readTxBody(q, req, cur.txType, cur);
          if (await periodClosed(q, cur.ownerScope, cur.ownerId, cur.date) || await periodClosed(q, cur.ownerScope, cur.ownerId, f.date)) throw conflict('FIN-002', 'El mes está cerrado.');
          await q.query(`UPDATE transactions SET account_id=$2, category_id=$3, amount=$4, currency=$5, exchange_rate=$6, amount_pen=$7, tx_date=$8, description=$9, vendor=$10, vendor_ruc=$11, payment_method=$12, income_source=$13, payer=$14, updated_at=now(), updated_by=$15, version=version+1 WHERE id=$1`,
          [cur.id, f.accountId, f.categoryId, f.amount, f.currency, f.exchangeRate, f.amountPen, f.date, f.description, f.vendor, f.vendorRuc, f.paymentMethod, f.incomeSource, f.payer, req.user.sub]);
          if (f.vendor && f.categoryId !== cur.categoryId) await q.query('INSERT INTO vendor_memory (owner_id, vendor_key, category_id) VALUES ($1,$2,$3) ON CONFLICT (owner_id, vendor_key) DO UPDATE SET category_id=$3, updated_at=now()', [req.user.sub, f.vendor.toLowerCase().slice(0, 120), f.categoryId]);
          if (f.receiptIds) {
            await q.query('DELETE FROM transaction_receipts WHERE transaction_id=$1', [cur.id]);
            for (const r of f.receiptIds) await q.query('INSERT INTO transaction_receipts VALUES ($1,$2) ON CONFLICT DO NOTHING', [cur.id, r]);
            await recomputeReceiptStatus(q, cur.id);
          }
          if (cur.status === 'PENDING_SUPPORT' || cur.status === 'CONFIRMED') await recheckSupport(q, cur.id, settings);
          const after = await getTx(q, cur.id);
          await audit(q, SVC, req, 'transaction', cur.id, 'UPDATE', diffObjects(cur, after, ['amount', 'currency', 'date', 'categoryName', 'description', 'vendor', 'paymentMethod', 'accountName']));
          await publishTx(q, cur.id, 'updated');
          return after;
        });
        res.json({ ...t, budget: await budgetInfo(db, t) });
      };
      app.patch('/api/v1/transactions/:id', requireUser, updateHandler);
      app.patch('/api/v1/expenses/:id', requireUser, updateHandler);
      app.patch('/api/v1/incomes/:id', requireUser, updateHandler);

      app.post('/api/v1/transactions/:id/void', requireUser, async (req, res) => {
        const cur = await getTx(db, v.uuid(req.params.id, 'id', { required: true }));
        if (!cur || !canReadTx(req.user, cur)) throw notFound('Transacción');
        const access = assertWrite(req.user, cur.ownerScope, cur.ownerId);
        if (access === 'CREATE' && cur.createdBy !== req.user.sub) throw forbidden();
        if (cur.status === 'VOIDED') throw conflict('FIN-009', 'La transacción ya está anulada.');
        const reason = v.str(req.body.reason, 'reason', { required: true, max: 300 });
        await db.tx(async (q) => {
          if (await periodClosed(q, cur.ownerScope, cur.ownerId, cur.date)) throw conflict('FIN-002', 'El mes está cerrado.');
          await q.query("UPDATE transactions SET status='VOIDED', void_reason=$2, updated_at=now(), updated_by=$3, version=version+1 WHERE id=$1", [cur.id, reason, req.user.sub]); // RN-09
          await audit(q, SVC, req, 'transaction', cur.id, 'VOID', { reason });
          await publishTx(q, cur.id, 'voided');
        });
        res.json(await getTx(db, cur.id));
      });
      app.post('/api/v1/transactions/:id/restore', requireUser, async (req, res) => {
        const cur = await getTx(db, req.params.id);
        if (!cur || !canReadTx(req.user, cur)) throw notFound('Transacción');
        if (assertWrite(req.user, cur.ownerScope, cur.ownerId) !== 'FULL' && cur.createdBy !== req.user.sub) throw forbidden();
        if (cur.status !== 'VOIDED') throw conflict('FIN-010', 'Solo se restauran transacciones anuladas.');
        const settings = await getSettings();
        await db.tx(async (q) => {
          await q.query("UPDATE transactions SET status='CONFIRMED', void_reason=NULL, updated_at=now(), version=version+1 WHERE id=$1", [cur.id]);
          await recheckSupport(q, cur.id, settings);
          await audit(q, SVC, req, 'transaction', cur.id, 'RESTORE');
          await publishTx(q, cur.id, 'updated');
        });
        res.json(await getTx(db, cur.id));
      });
      app.post('/api/v1/transactions/:id/approve', requirePerm('finance:team:write'), async (req, res) => {
        const cur = await getTx(db, req.params.id);
        if (!cur || cur.ownerScope !== 'TEAM' || !teamFull(req.user, cur.ownerId)) throw notFound('Transacción');
        if (cur.status !== 'PENDING_REVIEW') throw conflict('FIN-011', 'La transacción no está pendiente de revisión.');
        const s = await getSettings();
        await db.tx(async (q) => {
          const st = decideStatus('FULL', cur.txType, 'TEAM', cur.amountPen, cur.receiptIds.length > 0, s);
          await q.query('UPDATE transactions SET status=$2, updated_at=now(), updated_by=$3, version=version+1 WHERE id=$1', [cur.id, st, req.user.sub]);
          await audit(q, SVC, req, 'transaction', cur.id, 'APPROVE', { status: st });
          await publishTx(q, cur.id, 'updated');
        });
        res.json(await getTx(db, cur.id));
      });
      app.post('/api/v1/expenses/bulk-recategorize', requireUser, async (req, res) => {
        const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).slice(0, 500);
        const categoryId = v.uuid(req.body.categoryId, 'categoryId', { required: true });
        const cat = await getCat(db, categoryId);
        if (!cat || cat.kind !== 'EXPENSE') throw badRequest('FIN-005', 'Categoría inválida.');
        let n = 0;
        await db.tx(async (q) => {
          for (const id of ids) {
            const t = await getTx(q, id);
            if (!t || !canReadTx(req.user, t) || t.txType !== 'EXPENSE' || t.status === 'VOIDED') continue;
            if (assertWrite(req.user, t.ownerScope, t.ownerId) !== 'FULL') continue;
            if (await periodClosed(q, t.ownerScope, t.ownerId, t.date)) continue;
            await q.query('UPDATE transactions SET category_id=$2, updated_at=now(), updated_by=$3, version=version+1 WHERE id=$1', [id, categoryId, req.user.sub]);
            await publishTx(q, id, 'updated');
            n++;
          }
          await audit(q, SVC, req, 'transaction', null, 'BULK_RECATEGORIZE', { count: n, category: cat.name });
        });
        res.json({ updated: n });
      });

      async function recomputeReceiptStatus(q, txId) {
        await q.query(`UPDATE transactions SET receipt_status = CASE WHEN tx_type='INCOME' THEN 'NOT_REQUIRED' WHEN EXISTS (SELECT 1 FROM transaction_receipts r WHERE r.transaction_id=transactions.id) THEN 'WITH_RECEIPT' ELSE 'NONE' END WHERE id=$1`, [txId]);
      }
      async function recheckSupport(q, txId, s) {
        const t = await getTx(q, txId);
        if (!t || t.ownerScope !== 'TEAM' || t.txType !== 'EXPENSE' || !['CONFIRMED', 'PENDING_SUPPORT'].includes(t.status)) return;
        const st = t.amountPen > s.teamExpenseReceiptThreshold && t.receiptStatus !== 'WITH_RECEIPT' ? 'PENDING_SUPPORT' : 'CONFIRMED';
        if (st !== t.status) await q.query('UPDATE transactions SET status=$2 WHERE id=$1', [txId, st]);
      }

      // ================= Presupuestos (E10) =================
      app.get('/api/v1/budgets/:scope/:year/:month', requireUser, async (req, res) => {
        const { scope, ownerId } = resolveScope(req, { scope: req.params.scope, teamId: req.query.teamId });
        if (scope === 'TEAM' && !teamRead(req.user, ownerId)) throw forbidden();
        const y = +req.params.year; const m = +req.params.month;
        if (!(y > 2000 && m >= 1 && m <= 12)) throw badRequest('BUD-001', 'Periodo inválido.');
        const first = `${y}-${String(m).padStart(2, '0')}-01`;
        const { rows: b } = await db.query('SELECT * FROM budgets WHERE owner_scope=$1 AND owner_id=$2 AND year=$3 AND month=$4', [scope, ownerId, y, m]);
        const { rows: cats } = await db.query(`${CAT_SELECT} WHERE c.parent_id IS NULL AND c.kind='EXPENSE' AND c.active AND ${visibleCatCond} ORDER BY c.sort_order, c.name`, [req.user.sub, scope === 'TEAM' ? [ownerId] : []]);
        const spentSql = (fromExpr, months) => `SELECT COALESCE(p.id, c.id) AS cat, sum(t.amount_pen)/${months} AS v FROM transactions t JOIN categories c ON c.id=t.category_id LEFT JOIN categories p ON p.id=c.parent_id
          WHERE t.owner_scope=$1 AND t.owner_id=$2 AND t.tx_type='EXPENSE' AND t.status NOT IN ('VOIDED','PENDING_REVIEW') AND t.tx_date >= ${fromExpr} AND t.tx_date < $3::date ${months === 1 && fromExpr === '$3::date' ? '' : ''} GROUP BY 1`;
        const q1 = await db.query(`SELECT COALESCE(p.id, c.id) AS cat, sum(t.amount_pen) AS v FROM transactions t JOIN categories c ON c.id=t.category_id LEFT JOIN categories p ON p.id=c.parent_id
          WHERE t.owner_scope=$1 AND t.owner_id=$2 AND t.tx_type='EXPENSE' AND t.status NOT IN ('VOIDED','PENDING_REVIEW') AND t.tx_date >= $3::date AND t.tx_date < ($3::date + interval '1 month') GROUP BY 1`, [scope, ownerId, first]);
        const q2 = await db.query(spentSql("($3::date - interval '1 month')", 1), [scope, ownerId, first]);
        const q3 = await db.query(spentSql("($3::date - interval '3 month')", 3), [scope, ownerId, first]);
        const { rows: inc } = await db.query(`SELECT COALESCE(sum(amount_pen),0) AS v FROM transactions WHERE owner_scope=$1 AND owner_id=$2 AND tx_type='INCOME' AND status NOT IN ('VOIDED','PENDING_REVIEW') AND tx_date >= ($3::date - interval '3 month') AND tx_date < $3::date`, [scope, ownerId, first]);
        const map = (rows) => Object.fromEntries(rows.map((r) => [r.cat, Number(r.v)]));
        const spent = map(q1.rows); const prev = map(q2.rows); const avg3 = map(q3.rows);
        const lines = b[0] ? (await db.query('SELECT * FROM budget_lines WHERE budget_id=$1', [b[0].id])).rows : [];
        const lm = Object.fromEntries(lines.map((l) => [l.category_id, l]));
        const s = await getSettings();
        const items = cats.map((c) => ({ categoryId: c.id, name: c.name, color: c.color, icon: c.icon, planned: lm[c.id]?.planned ?? null, thresholds: lm[c.id]?.thresholds || s.budgetAlertThresholds, spent: spent[c.id] || 0, prevSpent: prev[c.id] || 0, avg3: Math.round((avg3[c.id] || 0) * 100) / 100 }));
        res.json({ scope, ownerId, year: y, month: m, exists: !!b[0], expectedIncome: b[0]?.expected_income ?? Math.round((Number(inc[0].v) / 3) * 100) / 100, lines: items, totalPlanned: items.reduce((a, x) => a + (x.planned || 0), 0), totalSpent: items.reduce((a, x) => a + x.spent, 0) });
      });
      async function saveBudget(q, req, scope, ownerId, y, m, lines, expectedIncome) {
        const { rows } = await q.query(`INSERT INTO budgets (owner_scope, owner_id, year, month, expected_income, updated_by) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (owner_scope, owner_id, year, month) DO UPDATE SET expected_income=$5, updated_at=now(), updated_by=$6 RETURNING id`, [scope, ownerId, y, m, expectedIncome, req.user.sub]);
        const bid = rows[0].id;
        await q.query('DELETE FROM budget_lines WHERE budget_id=$1', [bid]);
        for (const l of lines) {
          if (l.planned === null || l.planned === undefined || l.planned === '') continue;
          const planned = v.num(l.planned, 'planned', { min: 0, max: 1e9 });
          const th = (Array.isArray(l.thresholds) && l.thresholds.length ? l.thresholds : [80, 100]).map((x) => Math.min(200, Math.max(1, Math.round(+x))));
          await q.query('INSERT INTO budget_lines (budget_id, category_id, planned, thresholds) VALUES ($1,$2,$3,$4)', [bid, l.categoryId, planned, th]);
        }
        const { rows: bl } = await q.query('SELECT bl.category_id, bl.planned, bl.thresholds, c.name, c.color FROM budget_lines bl JOIN categories c ON c.id=bl.category_id WHERE bl.budget_id=$1', [bid]);
        await enqueue(q, SVC, 'budget.updated', { budgetId: bid, scope, ownerId, year: y, month: m, lines: bl.map((x) => ({ categoryId: x.category_id, name: x.name, color: x.color, planned: x.planned, thresholds: x.thresholds })) }, bid);
        await audit(q, SVC, req, 'budget', bid, 'UPDATE', { period: `${y}-${m}`, lines: bl.length });
        return bid;
      }
      function assertBudgetWrite(req, scope, ownerId) {
        if (scope === 'TEAM' && !(isAdmin(req.user) || (inTeam(req.user, ownerId) && hasPerm(req.user, 'finance:budget:manage')))) throw forbidden('Solo el responsable financiero define el presupuesto del equipo.');
      }
      app.put('/api/v1/budgets/:scope/:year/:month', requireUser, async (req, res) => {
        const { scope, ownerId } = resolveScope(req, { scope: req.params.scope, teamId: req.body.teamId ?? req.query.teamId });
        assertBudgetWrite(req, scope, ownerId);
        await db.tx((q) => saveBudget(q, req, scope, ownerId, +req.params.year, +req.params.month, Array.isArray(req.body.lines) ? req.body.lines : [], v.num(req.body.expectedIncome, 'expectedIncome', { min: 0 })));
        res.json({ ok: true });
      });
      app.post('/api/v1/budgets/:scope/:year/:month/copy-previous', requireUser, async (req, res) => {
        const { scope, ownerId } = resolveScope(req, { scope: req.params.scope, teamId: req.body.teamId ?? req.query.teamId });
        assertBudgetWrite(req, scope, ownerId);
        const y = +req.params.year; const m = +req.params.month;
        const py = m === 1 ? y - 1 : y; const pm = m === 1 ? 12 : m - 1;
        const { rows } = await db.query('SELECT bl.category_id, bl.planned, bl.thresholds, b.expected_income FROM budget_lines bl JOIN budgets b ON b.id=bl.budget_id WHERE b.owner_scope=$1 AND b.owner_id=$2 AND b.year=$3 AND b.month=$4', [scope, ownerId, py, pm]);
        if (!rows.length) throw notFound('Presupuesto del mes anterior');
        await db.tx((q) => saveBudget(q, req, scope, ownerId, y, m, rows.map((r) => ({ categoryId: r.category_id, planned: r.planned, thresholds: r.thresholds })), rows[0].expected_income));
        res.json({ copied: rows.length });
      });

      // ================= Recurrentes =================
      function nextRun(rule, start, after) {
        const rr = rrulestr(`DTSTART:${start.replace(/-/g, '')}T120000Z\nRRULE:${rule}`);
        const d = rr.after(new Date(after + 'T12:00:00Z'), false);
        return d ? d.toISOString().slice(0, 10) : null;
      }
      app.get('/api/v1/recurring-templates', requireUser, async (req, res) => {
        const { scope, ownerId } = resolveScope(req, req.query);
        if (scope === 'TEAM' && !teamRead(req.user, ownerId)) throw forbidden();
        const { rows } = await db.query('SELECT r.*, c.name AS category_name, c.color FROM recurring_templates r LEFT JOIN categories c ON c.id = (r.template->>\'categoryId\')::uuid WHERE r.owner_scope=$1 AND r.owner_id=$2 ORDER BY r.active DESC, r.next_run_on', [scope, ownerId]);
        res.json({ items: rows.map((r) => ({ id: r.id, txType: r.tx_type, template: r.template, rrule: r.rrule, startDate: r.start_date, endDate: r.end_date, nextRunOn: r.next_run_on, active: r.active, categoryName: r.category_name, categoryColor: r.color })) });
      });
      app.post('/api/v1/recurring-templates', requireUser, async (req, res) => {
        const txType = v.enum(req.body.txType, 'txType', ['EXPENSE', 'INCOME'], { required: true });
        const tpl = req.body.template || {};
        const { scope, ownerId } = resolveScope(req, tpl);
        assertWrite(req.user, scope, ownerId);
        const startDate = v.date(req.body.startDate, 'startDate') || todayLocal();
        const rule = String(req.body.rrule || 'FREQ=MONTHLY').replace(/^RRULE:/, '');
        let first;
        try { first = nextRun(rule, startDate, addDays(startDate, -1)); } catch { throw badRequest('FIN-012', 'Regla de recurrencia inválida.'); }
        if (!first) throw badRequest('FIN-012', 'La regla no genera fechas.');
        const { rows } = await db.query('INSERT INTO recurring_templates (owner_scope, owner_id, tx_type, template, rrule, start_date, end_date, next_run_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id', [scope, ownerId, txType, JSON.stringify({ ...tpl, scope, teamId: scope === 'TEAM' ? ownerId : undefined }), rule, startDate, v.date(req.body.endDate, 'endDate'), first, req.user.sub]);
        res.status(201).json({ id: rows[0].id, nextRunOn: first });
      });
      app.patch('/api/v1/recurring-templates/:id', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT * FROM recurring_templates WHERE id=$1', [req.params.id]);
        const r = rows[0];
        if (!r) throw notFound('Plantilla');
        assertWrite(req.user, r.owner_scope, r.owner_id);
        await db.query('UPDATE recurring_templates SET active=$2, template = template || $3::jsonb WHERE id=$1', [r.id, req.body.active ?? r.active, JSON.stringify(req.body.template || {})]);
        res.json({ ok: true });
      });
      app.delete('/api/v1/recurring-templates/:id', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT * FROM recurring_templates WHERE id=$1', [req.params.id]);
        if (!rows[0]) throw notFound('Plantilla');
        assertWrite(req.user, rows[0].owner_scope, rows[0].owner_id);
        await db.query('DELETE FROM recurring_templates WHERE id=$1', [rows[0].id]);
        res.status(204).end();
      });

      // ================= Importación (UC-38) =================
      const HEADER_HINTS = { date: ['fecha', 'date', 'f. operación', 'fecha operacion'], amount: ['monto', 'importe', 'amount', 'valor', 'total'], description: ['descripción', 'descripcion', 'detalle', 'concepto', 'description', 'glosa'], category: ['categoría', 'categoria', 'category'], vendor: ['comercio', 'proveedor', 'vendor', 'establecimiento'], type: ['tipo', 'type'], currency: ['moneda', 'currency'] };
      app.post('/api/v1/imports', requireUser, upload.single('file'), async (req, res) => {
        if (!req.file) throw badRequest('IMP-001', 'Adjunta un archivo CSV o Excel.');
        const { scope, ownerId } = resolveScope(req, req.body);
        if (scope === 'TEAM' && !teamFull(req.user, ownerId)) throw forbidden('Solo el responsable financiero importa movimientos del equipo.');
        let headers = []; let rows = [];
        const name = req.file.originalname.toLowerCase();
        if (name.endsWith('.xlsx')) {
          const wb = new ExcelJS.Workbook();
          await wb.xlsx.load(req.file.buffer);
          const ws = wb.worksheets[0];
          ws.eachRow((row, i) => {
            const vals = row.values.slice(1).map((c) => (c && typeof c === 'object' ? (c instanceof Date ? c.toISOString().slice(0, 10) : c.result ?? c.text ?? '') : c ?? ''));
            if (i === 1) headers = vals.map((h) => String(h).trim()); else rows.push(vals.map((x) => String(x)));
          });
        } else if (name.endsWith('.csv') || name.endsWith('.txt')) {
          const text = req.file.buffer.toString('utf8').replace(/^\uFEFF/, '');
          const delimiter = (text.split('\n')[0].match(/;/g) || []).length > (text.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
          const recs = parseCsv(text, { delimiter, skip_empty_lines: true, relax_column_count: true, trim: true });
          headers = recs[0] || []; rows = recs.slice(1);
        } else throw badRequest('IMP-002', 'Formato no soportado. Usa CSV o XLSX.');
        if (!headers.length || !rows.length) throw badRequest('IMP-003', 'El archivo no tiene datos.');
        rows = rows.slice(0, 2000);
        const mapping = {};
        for (const [field, hints] of Object.entries(HEADER_HINTS)) {
          const idx = headers.findIndex((h) => hints.some((x) => String(h).toLowerCase().includes(x)));
          if (idx >= 0) mapping[field] = idx;
        }
        const { rows: ins } = await db.query('INSERT INTO imports (owner_scope, owner_id, created_by, file_name, headers, rows) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [scope, ownerId, req.user.sub, req.file.originalname, JSON.stringify(headers), JSON.stringify(rows)]);
        res.status(201).json({ id: ins[0].id, headers, preview: rows.slice(0, 10), total: rows.length, suggestedMapping: mapping });
      });
      function parseDate(s) {
        const t = String(s || '').trim();
        let m;
        if ((m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t))) return `${m[1]}-${m[2]}-${m[3]}`;
        if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(t))) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
        if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + +t * 86400000).toISOString().slice(0, 10);
        return null;
      }
      function parseAmount(s) {
        let t = String(s || '').replace(/[^\d,.-]/g, '');
        if (/,\d{1,2}$/.test(t) && t.includes('.')) t = t.replace(/\./g, '').replace(',', '.');
        else if (/,\d{1,2}$/.test(t)) t = t.replace(',', '.');
        else t = t.replace(/,/g, '');
        const n = parseFloat(t);
        return Number.isFinite(n) ? n : null;
      }
      app.post('/api/v1/imports/:id/confirm', requireUser, async (req, res) => {
        const { rows } = await db.query('SELECT * FROM imports WHERE id=$1 AND created_by=$2', [req.params.id, req.user.sub]);
        const imp = rows[0];
        if (!imp) throw notFound('Importación');
        if (imp.status !== 'PREVIEW') throw conflict('IMP-004', 'Esta importación ya fue procesada.');
        const mp = req.body.mapping || {};
        if (mp.date === undefined || mp.amount === undefined) throw badRequest('IMP-005', 'Indica al menos las columnas de fecha y monto.');
        const defaultType = v.enum(req.body.txType, 'txType', ['EXPENSE', 'INCOME'], { def: 'EXPENSE' });
        const { rows: cats } = await db.query(`SELECT c.id, lower(c.name) AS n, c.kind FROM categories c WHERE c.active AND ${visibleCatCond}`, [req.user.sub, imp.owner_scope === 'TEAM' ? [imp.owner_id] : []]);
        const fallback = { EXPENSE: req.body.defaultExpenseCategoryId || cats.find((c) => c.kind === 'EXPENSE' && c.n === 'otros')?.id, INCOME: req.body.defaultIncomeCategoryId || cats.find((c) => c.kind === 'INCOME' && c.n === 'otros ingresos')?.id };
        const errors = []; let created = 0;
        const settings = await getSettings();
        await db.tx(async (q) => {
          for (const [i, r] of imp.rows.entries()) {
            await q.query('SAVEPOINT row_sp');
            try {
              const date = parseDate(r[mp.date]);
              let amount = parseAmount(r[mp.amount]);
              if (!date) throw new Error('Fecha inválida');
              if (amount === null || amount === 0) throw new Error('Monto inválido');
              let txType = defaultType;
              if (mp.type !== undefined && r[mp.type]) txType = /ingres|income|abono|cr[eé]dito/i.test(r[mp.type]) ? 'INCOME' : 'EXPENSE';
              else if (amount < 0 && req.body.signDeterminesType) txType = 'EXPENSE';
              else if (amount > 0 && req.body.signDeterminesType) txType = 'INCOME';
              amount = Math.abs(amount);
              const catName = mp.category !== undefined ? String(r[mp.category] || '').toLowerCase().trim() : '';
              const cat = cats.find((c) => c.kind === txType && c.n === catName) || { id: fallback[txType] };
              const fakeReq = { ...req, body: { scope: imp.owner_scope, teamId: imp.owner_scope === 'TEAM' ? imp.owner_id : undefined, amount, date, categoryId: cat.id, currency: mp.currency !== undefined && /usd|\$/i.test(r[mp.currency]) ? 'USD' : 'PEN', exchangeRate: req.body.exchangeRate, description: mp.description !== undefined ? String(r[mp.description] || '').slice(0, 250) : null, vendor: mp.vendor !== undefined ? String(r[mp.vendor] || '').slice(0, 120) || null : null, accountId: req.body.accountId || undefined, paymentMethod: 'TRANSFER' } };
              await createTx(q, fakeReq, txType, { importId: imp.id, access: 'FULL', settings });
              await q.query('RELEASE SAVEPOINT row_sp');
              created++;
            } catch (e) { await q.query('ROLLBACK TO SAVEPOINT row_sp'); errors.push({ row: i + 2, message: e.message }); }
          }
          await q.query("UPDATE imports SET status='DONE', result=$2 WHERE id=$1", [imp.id, JSON.stringify({ created, errors })]);
          await audit(q, SVC, req, 'import', imp.id, 'CONFIRM', { created, errors: errors.length, file: imp.file_name });
        });
        res.json({ created, errors });
      });

      // ================= Cierre de mes (RN-10) y tipo de cambio =================
      app.get('/api/v1/periods', requireUser, async (req, res) => {
        const teamId = v.uuid(req.query.teamId, 'teamId', { required: true });
        if (!teamRead(req.user, teamId) && !inTeam(req.user, teamId)) throw forbidden();
        const { rows } = await db.query('SELECT * FROM periods WHERE team_id=$1 ORDER BY year DESC, month DESC LIMIT 24', [teamId]);
        res.json({ items: rows.map((p) => ({ year: p.year, month: p.month, status: p.status, closedAt: p.closed_at, closedBy: p.closed_by })) });
      });
      for (const action of ['close', 'reopen']) {
        app.post(`/api/v1/periods/:year/:month/${action}`, requirePerm('finance:team:write'), async (req, res) => {
          const teamId = v.uuid(req.body.teamId, 'teamId', { required: true });
          if (!teamFull(req.user, teamId)) throw forbidden();
          if (action === 'close') {
            const { rows } = await db.query("SELECT count(*)::int AS n FROM transactions WHERE owner_scope='TEAM' AND owner_id=$1 AND status='PENDING_REVIEW' AND date_part('year',tx_date)=$2 AND date_part('month',tx_date)=$3", [teamId, +req.params.year, +req.params.month]);
            if (rows[0].n > 0 && !req.body.force) throw conflict('FIN-013', `Hay ${rows[0].n} registros pendientes de revisión en el mes.`, { pending: rows[0].n });
          }
          await db.tx(async (q) => {
            await q.query(`INSERT INTO periods (team_id, year, month, status, closed_by, closed_at) VALUES ($1,$2,$3,$4,$5, now()) ON CONFLICT (team_id, year, month) DO UPDATE SET status=$4, closed_by=$5, closed_at=now()`, [teamId, +req.params.year, +req.params.month, action === 'close' ? 'CLOSED' : 'OPEN', req.user.sub]);
            await audit(q, SVC, req, 'period', `${teamId}:${req.params.year}-${req.params.month}`, action.toUpperCase());
          });
          res.json({ status: action === 'close' ? 'CLOSED' : 'OPEN' });
        });
      }
      app.get('/api/v1/exchange-rates', requireUser, async (req, res) => {
        const date = v.date(req.query.date, 'date') || todayLocal();
        const { rows } = await db.query("SELECT * FROM exchange_rates WHERE from_ccy=$1 AND to_ccy='PEN' AND rate_date <= $2 ORDER BY rate_date DESC LIMIT 1", [req.query.from || 'USD', date]);
        if (!rows[0]) throw notFound('Tipo de cambio');
        res.json({ date: rows[0].rate_date, from: rows[0].from_ccy, to: 'PEN', rate: rows[0].rate, source: rows[0].source, exact: rows[0].rate_date === date });
      });
      app.put('/api/v1/exchange-rates', requireUser, async (req, res) => {
        if (!(isAdmin(req.user) || hasPerm(req.user, 'finance:team:write'))) throw forbidden();
        const date = v.date(req.body.date, 'date', { required: true });
        const rate = v.num(req.body.rate, 'rate', { required: true, min: 0.0001, max: 100000 });
        await db.query("INSERT INTO exchange_rates (rate_date, from_ccy, to_ccy, rate, source) VALUES ($1,$2,'PEN',$3,'MANUAL') ON CONFLICT (rate_date, from_ccy, to_ccy) DO UPDATE SET rate=$3", [date, req.body.from || 'USD', rate]);
        res.json({ ok: true });
      });

      // ================= Internos / jobs =================
      app.get('/internal/transactions/:id', requireInternal, async (req, res) => { const t = await getTx(db, req.params.id); if (!t) throw notFound('Transacción'); res.json(t); });
      app.post('/internal/jobs/recurring', requireInternal, async (_req, res) => {
        const today = todayLocal();
        const { rows } = await db.query('SELECT * FROM recurring_templates WHERE active AND next_run_on IS NOT NULL AND next_run_on <= $1', [today]);
        let created = 0;
        const settings = await getSettings();
        for (const r of rows) {
          try {
            await db.tx(async (q) => {
              let runDate = r.next_run_on;
              let guard = 0;
              while (runDate && runDate <= today && guard++ < 24) {
                if (r.end_date && runDate > r.end_date) { runDate = null; break; }
                const fakeReq = { user: { sub: r.created_by, name: 'Programado', teams: r.owner_scope === 'TEAM' ? [r.owner_id] : [], roles: [], perms: ['finance:team:write'] }, body: { ...r.template, date: runDate }, headers: {}, query: {} };
                await createTx(q, fakeReq, r.tx_type, { recurringId: r.id, access: 'FULL', settings });
                created++;
                runDate = nextRun(r.rrule, r.start_date, runDate);
              }
              await q.query('UPDATE recurring_templates SET next_run_on=$2, active = $2 IS NOT NULL WHERE id=$1', [r.id, runDate]);
            });
          } catch (e) { /* p.ej. mes cerrado: se reintenta en la próxima ejecución */ }
        }
        res.json({ templates: rows.length, created });
      });

      // ================= Eventos consumidos =================
      await bus.subscribe(['receipt.linked', 'receipt.unlinked', 'settings.updated'], idempotent(db, async (evt) => {
        const d = evt.data;
        if (evt.type === 'settings.updated') return invalidateSettings();
        const settings = await getSettings();
        await db.tx(async (q) => {
          const { rows } = await q.query('SELECT id FROM transactions WHERE id=$1', [d.transactionId]);
          if (!rows[0]) return;
          if (evt.type === 'receipt.linked') await q.query('INSERT INTO transaction_receipts VALUES ($1,$2) ON CONFLICT DO NOTHING', [d.transactionId, d.receiptId]);
          else await q.query('DELETE FROM transaction_receipts WHERE transaction_id=$1 AND receipt_id=$2', [d.transactionId, d.receiptId]);
          await recomputeReceiptStatus(q, d.transactionId);
          await recheckSupport(q, d.transactionId, settings);
          await publishTx(q, d.transactionId, 'updated');
        });
      }));
    },
  });
}

async function seedCategories(db) {
  const { rows } = await db.query("SELECT 1 FROM categories WHERE is_system LIMIT 1");
  if (rows.length) return;
  await db.tx(async (q) => {
    for (const [i, [kind, name, icon, color, subs]] of SEED.entries()) {
      const { rows: r } = await q.query("INSERT INTO categories (owner_scope, kind, name, icon, color, is_system, sort_order) VALUES ('GLOBAL',$1,$2,$3,$4,true,$5) RETURNING id", [kind, name, icon, color, i]);
      for (const [j, s] of subs.entries()) await q.query("INSERT INTO categories (parent_id, owner_scope, kind, name, icon, color, is_system, sort_order) VALUES ($1,'GLOBAL',$2,$3,$4,$5,true,$6)", [r[0].id, kind, s, icon, color, j]);
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
