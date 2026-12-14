// Prueba de humo end-to-end contra el API Gateway (requiere `npm run dev` en ejecución).
// Recorre los flujos principales de todas las épicas. Uso: npm run smoke
import crypto from 'node:crypto';

const BASE = process.env.API_URL || 'http://localhost:8080';
const ADMIN = { email: process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@teamhub.local', password: process.env.BOOTSTRAP_ADMIN_PASSWORD || 'TeamHub#Admin2026' };
let passed = 0; let failed = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Session {
  constructor() { this.cookie = ''; this.token = ''; }
  async req(method, path, body, { raw = false, headers = {} } = {}) {
    const h = { 'x-requested-with': 'teamhub', ...headers };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    if (this.cookie) h.cookie = this.cookie;
    if (body !== undefined && !(body instanceof Buffer) && !(body instanceof FormData)) h['content-type'] = 'application/json';
    const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : body instanceof Buffer || body instanceof FormData ? body : JSON.stringify(body), redirect: 'manual' });
    const sc = res.headers.getSetCookie?.() || [];
    for (const c of sc) { const [kv] = c.split(';'); if (kv.startsWith('th_rt=')) this.cookie = kv; }
    if (raw) return res;
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }
  async login(email, password) {
    const r = await this.req('POST', '/api/v1/auth/login', { email, password });
    if (r.data?.accessToken) this.token = r.data.accessToken;
    return r;
  }
  async refresh() { const r = await this.req('POST', '/api/v1/auth/refresh'); if (r.data?.accessToken) this.token = r.data.accessToken; return r; }
}

async function step(name, fn) {
  try { await fn(); passed++; console.log(`  \x1b[32m✔\x1b[0m ${name}`); }
  catch (e) { failed++; console.log(`  \x1b[31m✘ ${name}\x1b[0m\n     ${e.message}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
const ok = (r, code = 200) => { if (r.status !== code) throw new Error(`HTTP ${r.status} (esperado ${code}): ${JSON.stringify(r.data).slice(0, 300)}`); return r.data; };

// TOTP para probar MFA
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function b32d(s) { let bits = 0, val = 0; const out = []; for (const ch of s) { val = (val << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }
function totp(secret) { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000))); const h = crypto.createHmac('sha1', b32d(secret)).update(b).digest(); const o = h[h.length - 1] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); }

const admin = new Session();
const ana = new Session();
const ctx = {};
const stamp = Date.now().toString(36);

console.log(`\nTeamHub · prueba de humo contra ${BASE}\n`);
console.log('E01 Identidad y acceso');
await step('Login con credenciales (UC-01)', async () => { const d = ok(await admin.login(ADMIN.email, ADMIN.password)); expect(d.accessToken && admin.cookie, 'sin tokens'); });
await step('Credenciales inválidas → AUTH-001 genérico', async () => { const r = await new Session().login(ADMIN.email, 'incorrecta-123'); expect(r.status === 401 && r.data.code === 'AUTH-001', JSON.stringify(r.data)); });
await step('Renovación con rotación de refresh token', async () => { const before = admin.cookie; ok(await admin.refresh()); expect(admin.cookie !== before, 'no rotó'); });
await step('Reutilización de refresh token revoca la familia (tras 15 s de gracia)', async () => {
  const s = new Session(); ok(await s.login(ADMIN.email, ADMIN.password)); const old = s.cookie; ok(await s.refresh());
  await sleep(15500); // pasado el periodo de gracia de 15 s para solicitudes concurrentes
  const evil = new Session(); evil.cookie = old; const r = await evil.refresh(); expect(r.status === 401, 'reuso aceptado');
  const r2 = await s.refresh(); expect(r2.status === 401, 'familia no revocada');
});
await step('Sin token → 401 en API protegida', async () => { const r = await new Session().req('GET', '/api/v1/me'); expect(r.status === 401, String(r.status)); });

console.log('E02 Administración');
await step('Crear equipo con líder (UC-09)', async () => {
  const me = ok(await admin.req('GET', '/api/v1/me')); ctx.adminId = me.id;
  ctx.team = ok(await admin.req('POST', '/api/v1/teams', { name: `Operaciones TI ${stamp}`, leaderId: me.id, memberIds: [] }), 201);
  await sleep(600); ok(await admin.refresh());
  const me2 = ok(await admin.req('GET', '/api/v1/me')); expect(me2.teams.some((t) => t.id === ctx.team.id), 'no está en el equipo');
});
await step('Invitar usuaria y activar desde el correo (UC-08)', async () => {
  ctx.anaEmail = `ana.${stamp}@teamhub.local`;
  const u = ok(await admin.req('POST', '/api/v1/users', { email: ctx.anaEmail, fullName: 'Ana Torres', roles: ['MEMBER', 'FIN_MANAGER'], teamIds: [ctx.team.id] }), 201); ctx.anaId = u.id;
  let link;
  for (let i = 0; i < 20 && !link; i++) { await sleep(300); const mb = ok(await admin.req('GET', `/api/v1/dev/mailbox?to=${encodeURIComponent(ctx.anaEmail)}`)); link = mb.items.find((m) => m.template === 'invitation')?.links[0]; }
  expect(link, 'sin correo de invitación');
  const token = new URL(link).searchParams.get('token');
  const weak = await ana.req('POST', '/api/v1/auth/invitations/accept', { token, password: 'corta' }); expect(weak.status === 422, 'aceptó contraseña débil');
  const r = await ana.req('POST', '/api/v1/auth/invitations/accept', { token, password: 'Ana#Segura2026!' });
  expect(r.status === 410 || r.status === 200, JSON.stringify(r.data));
  // el primer intento débil consumió el token? No: la validación ocurre antes de marcarlo como usado dentro de la misma transacción.
  if (r.status === 200) ana.token = r.data.accessToken;
  await sleep(500); ok(await ana.login(ctx.anaEmail, 'Ana#Segura2026!'));
  const me = ok(await ana.req('GET', '/api/v1/me')); expect(me.status === 'ACTIVE', `estado ${me.status}`);
});
await step('Roles, permisos y parámetros', async () => { const r = ok(await admin.req('GET', '/api/v1/roles')); expect(r.items.length >= 5, 'roles'); const s = ok(await admin.req('GET', '/api/v1/settings')); expect(s.teamExpenseReceiptThreshold === 500, 'umbral'); });
await step('Colaborador no puede administrar usuarios (RBAC)', async () => { const r = await ana.req('GET', '/api/v1/users'); expect(r.status === 403, String(r.status)); });

console.log('E04–E06 Productividad');
await step('Crear actividad a demanda (UC-16)', async () => {
  ctx.act = ok(await admin.req('POST', '/api/v1/activities', { type: 'ON_DEMAND', title: 'Migración de file server', teamId: ctx.team.id, ownerId: ctx.anaId, priority: 'HIGH', startDate: '2026-12-01', endDate: '2026-12-05', estimatedMinutes: 240 }), 201);
  expect(/^ACT-\d{4}$/.test(ctx.act.code), ctx.act.code);
});
await step('Fin < inicio → ACT-001', async () => { const r = await admin.req('POST', '/api/v1/activities', { type: 'ON_DEMAND', title: 'x', teamId: ctx.team.id, startDate: '2026-12-05', endDate: '2026-12-01' }); expect(r.data.code === 'ACT-001', JSON.stringify(r.data)); });
await step('Actividad recurrente semanal L y V genera ocurrencias (UC-17)', async () => {
  const prev = ok(await admin.req('GET', '/api/v1/activities/preview-recurrence?rule=FREQ%3DWEEKLY%3BBYDAY%3DMO%2CFR')); expect(prev.dates.length === 5, 'preview');
  ctx.rec = ok(await admin.req('POST', '/api/v1/activities', { type: 'RECURRENT', title: 'Revisión de accesos', teamId: ctx.team.id, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO,FR', estimatedMinutes: 60 }), 201);
  const occ = ok(await admin.req('GET', `/api/v1/activities/${ctx.rec.id}/occurrences`)); expect(occ.items.length >= 3, `ocurrencias=${occ.items.length}`); ctx.occ = occ.items[0];
});
await step('Regla sin fechas → ACT-003', async () => { const r = await admin.req('POST', '/api/v1/activities', { type: 'RECURRENT', title: 'x', teamId: ctx.team.id, recurrenceRule: 'FREQ=DAILY;COUNT=1', startDate: '2026-12-10', endDate: '2026-12-09' }); expect(['ACT-003', 'ACT-001'].includes(r.data.code), JSON.stringify(r.data)); });
await step('Máquina de estados: iniciar → bloquear (motivo) → desbloquear → completar', async () => {
  ok(await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { to: 'IN_PROGRESS' }));
  const noReason = await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { event: 'block' }); expect(noReason.data.code === 'ACT-004', 'sin motivo');
  ok(await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { event: 'block', reason: 'Espera proveedor' }));
  ok(await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { event: 'unblock' }));
  const done = ok(await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { to: 'DONE' })); expect(done.status === 'DONE', done.status);
  const bad = await ana.req('POST', `/api/v1/activities/${ctx.act.id}/transitions`, { to: 'CANCELLED' }); expect(bad.status === 409, 'transición inválida aceptada');
});
await step('Colaborador no puede cancelar (RN-05)', async () => { const a = ok(await ana.req('POST', '/api/v1/activities', { type: 'ON_DEMAND', title: 'Otra', teamId: ctx.team.id }), 201); const r = await ana.req('POST', `/api/v1/activities/${a.id}/transitions`, { event: 'cancel', reason: 'x' }); expect(r.status === 403, String(r.status)); ctx.act2 = a; });
await step('Completar ocurrencia y vista Kanban (work-items)', async () => {
  ok(await admin.req('POST', `/api/v1/occurrences/${ctx.occ.id}/transitions`, { to: 'DONE' }));
  const w = ok(await admin.req('GET', `/api/v1/work-items?teamId=${ctx.team.id}`)); expect(w.items.some((x) => x.kind === 'occurrence') && w.items.some((x) => x.kind === 'activity'), 'work-items');
});
await step('Comentario con @mención e historial (UC-20)', async () => {
  ok(await admin.req('POST', `/api/v1/activities/${ctx.act.id}/comments`, { body: '@Ana revisa el informe', mentions: [ctx.anaId] }), 201);
  const h = ok(await admin.req('GET', `/api/v1/activities/${ctx.act.id}/history`)); expect(h.items.length >= 5, `historial=${h.items.length}`);
});
await step('Pendiente rápido con atajos "mañana 5pm !alta #" (UC-23)', async () => {
  const t = ok(await ana.req('POST', '/api/v1/tasks/quick', { text: 'Enviar informe SLA mañana 5pm !alta' }), 201);
  expect(t.title === 'Enviar informe SLA' && t.priority === 'HIGH' && t.dueAt && t.hasTime, JSON.stringify(t)); ctx.task = t;
  const st = ok(await ana.req('POST', `/api/v1/tasks/${t.id}/subtasks`, { title: 'Revisar tickets' }), 201); expect(st.subtasks.length === 1, 'subtarea');
  const md = ok(await ana.req('GET', '/api/v1/my-day')); expect(md.groups.upcoming.some((x) => x.id === t.id), 'Mi día');
});
await step('Registrar tiempo "1h30" y límite de 24 h (UC-27)', async () => {
  const e = ok(await ana.req('POST', '/api/v1/time-entries', { activityId: ctx.act.id, duration: '1h30' }), 201); expect(e.minutes === 90, String(e.minutes));
  const r = await ana.req('POST', '/api/v1/time-entries', { activityId: ctx.act.id, duration: '23h' }); expect(r.data.code === 'TIME-001', JSON.stringify(r.data));
});
await step('Enviar y aprobar hoja de tiempo (UC-29)', async () => {
  const sh = ok(await ana.req('GET', '/api/v1/timesheets/me')); ok(await ana.req('POST', `/api/v1/timesheets/me/${sh.week}/submit`));
  const locked = await ana.req('POST', '/api/v1/time-entries', { activityId: ctx.act.id, duration: '10m' }); expect(locked.data.code === 'TIME-002', 'semana no bloqueada');
  const team = ok(await admin.req('GET', `/api/v1/timesheets/team?week=${sh.week}`)); expect(team.items.some((i) => i.userId === ctx.anaId), 'no aparece en equipo');
  ok(await admin.req('POST', `/api/v1/timesheets/${ctx.anaId}/${sh.week}/approve`));
});

console.log('E07–E10 Finanzas y boletas');
await step('Categorías predefinidas y registrar gasto (UC-33)', async () => {
  const c = ok(await ana.req('GET', '/api/v1/categories?kind=EXPENSE'));
  ctx.transport = c.items.find((x) => x.name === 'Transporte' && !x.parentId); ctx.taxi = c.items.find((x) => x.name === 'Taxi / apps');
  expect(ctx.transport && ctx.taxi, 'categorías');
  const e = ok(await ana.req('POST', '/api/v1/expenses', { amount: 45, categoryId: ctx.taxi.id, vendor: 'Taxi Satelital', description: 'Taxi aeropuerto', paymentMethod: 'CREDIT_CARD' }), 201);
  expect(/^GST-\d{6}$/.test(e.code) && e.status === 'CONFIRMED' && e.receiptStatus === 'NONE', JSON.stringify(e)); ctx.exp = e;
});
await step('Sugerencia de categoría por comercio (RF-083)', async () => { const s = ok(await ana.req('GET', '/api/v1/categories/suggest?vendor=taxi%20sat')); expect(s.categoryId === ctx.taxi.id, 'sin sugerencia'); });
await step('Monto ≤ 0 → FIN-001 y USD sin tipo de cambio → FIN-003', async () => {
  const r = await ana.req('POST', '/api/v1/expenses', { amount: 0, categoryId: ctx.taxi.id }); expect(r.data.code === 'FIN-001' || r.data.code === 'VAL-006', JSON.stringify(r.data));
  const u = await ana.req('POST', '/api/v1/expenses', { amount: 10, currency: 'USD', date: '2026-01-02', categoryId: ctx.taxi.id }); expect(u.data.code === 'FIN-003', JSON.stringify(u.data));
  const ok2 = ok(await ana.req('POST', '/api/v1/expenses', { amount: 10, currency: 'USD', exchangeRate: 3.75, date: '2026-01-02', categoryId: ctx.taxi.id }), 201); expect(ok2.amountPen === 37.5, String(ok2.amountPen));
});
await step('Presupuesto y alerta al 80 % (UC-44/46)', async () => {
  const ym = ctx.exp.date.slice(0, 7); const [y, m] = ym.split('-');
  ok(await ana.req('PUT', `/api/v1/budgets/PERSONAL/${y}/${+m}`, { lines: [{ categoryId: ctx.transport.id, planned: 100 }] }));
  const e = ok(await ana.req('POST', '/api/v1/expenses', { amount: 40, categoryId: ctx.taxi.id, vendor: 'Uber' }), 201);
  expect(e.budget && e.budget.consumption >= 0.8, JSON.stringify(e.budget));
  let n;
  for (let i = 0; i < 20; i++) { await sleep(300); n = ok(await ana.req('GET', '/api/v1/notifications')); if (n.items.some((x) => x.type === 'BUDGET')) break; }
  expect(n.items.some((x) => x.type === 'BUDGET'), 'sin notificación de presupuesto');
  const b = ok(await ana.req('GET', `/api/v1/budgets/PERSONAL/${y}/${+m}`)); expect(b.lines.find((l) => l.categoryId === ctx.transport.id).spent === 85, 'gastado');
});
await step('Gasto de equipo > umbral sin boleta → PENDING_SUPPORT (RN-08)', async () => {
  await sleep(300); ok(await ana.refresh());
  const e = ok(await ana.req('POST', '/api/v1/expenses', { scope: 'TEAM', teamId: ctx.team.id, amount: 800, categoryId: ctx.taxi.id }), 201);
  expect(e.status === 'PENDING_SUPPORT', e.status); ctx.teamExp = e;
});
await step('Subir boleta con URL firmada, detectar duplicado y vincular (UC-39/43)', async () => {
  const png = Buffer.from('89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000D4944415478DA63F8FFFF3F0005FE02FEA7D6A4E00000000049454E44AE426082', 'hex');
  const sha = crypto.createHash('sha256').update(png).digest('hex');
  const u = ok(await ana.req('POST', '/api/v1/receipts/upload-url', { fileName: 'boleta.png', mime: 'image/png', size: png.length, sha256: sha, scope: 'TEAM', teamId: ctx.team.id }), 201);
  const put = await fetch(BASE + u.uploadUrl, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png }); expect(put.status === 201, `PUT ${put.status} ${await put.text()}`);
  const fake = await ana.req('POST', '/api/v1/receipts/upload-url', { fileName: 'x.pdf', mime: 'application/exe', size: 10, sha256: sha }); expect(fake.status === 415, 'mime no validado');
  ok(await ana.req('POST', `/api/v1/receipts/${u.receiptId}/complete`, { docType: 'BOLETA', series: 'B001', number: '004512', issuerRuc: '20123456789', transactionId: ctx.teamExp.id }));
  const dup = await ana.req('POST', '/api/v1/receipts/upload-url', { fileName: 'boleta.png', mime: 'image/png', size: png.length, sha256: sha }); expect(dup.data.code === 'DOC-003', JSON.stringify(dup.data));
  let t; for (let i = 0; i < 20; i++) { await sleep(300); t = ok(await ana.req('GET', `/api/v1/transactions/${ctx.teamExp.id}`)); if (t.status === 'CONFIRMED') break; }
  expect(t.receiptStatus === 'WITH_RECEIPT' && t.status === 'CONFIRMED', `${t.receiptStatus}/${t.status}`);
  const pv = ok(await ana.req('GET', `/api/v1/receipts/${u.receiptId}/preview-url`)); const f = await fetch(BASE + pv.url); expect(f.status === 200 && (await f.arrayBuffer()).byteLength === png.length, 'descarga');
});
await step('Privacidad: el admin no ve finanzas personales de Ana (RN-13)', async () => { const r = await admin.req('GET', `/api/v1/transactions/${ctx.exp.id}`); expect(r.status === 404, String(r.status)); });
await step('Anular gasto (RN-09) y cierre de mes (RN-10)', async () => {
  ok(await ana.req('POST', `/api/v1/transactions/${ctx.exp.id}/void`, { reason: 'Duplicado' }));
  const [y, m] = ctx.teamExp.date.split('-');
  ok(await ana.req('POST', `/api/v1/periods/${y}/${+m}/close`, { teamId: ctx.team.id }));
  const r = await ana.req('POST', '/api/v1/expenses', { scope: 'TEAM', teamId: ctx.team.id, amount: 10, categoryId: ctx.taxi.id, date: ctx.teamExp.date }); expect(r.data.code === 'FIN-002', JSON.stringify(r.data));
  ok(await ana.req('POST', `/api/v1/periods/${y}/${+m}/reopen`, { teamId: ctx.team.id }));
});
await step('Importar CSV con mapeo (UC-38)', async () => {
  const fd = new FormData(); fd.append('file', new Blob(['Fecha;Monto;Detalle;Categoría\n01/12/2026;12,50;Café;Alimentación\n02/12/2026;S/ 1,200.00;Laptop;Compras\nmala;x;y;z\n'], { type: 'text/csv' }), 'movs.csv'); fd.append('scope', 'PERSONAL');
  const imp = ok(await ana.req('POST', '/api/v1/imports', fd), 201); expect(imp.total === 3 && imp.suggestedMapping.date === 0 && imp.suggestedMapping.amount === 1, JSON.stringify(imp.suggestedMapping));
  const r = ok(await ana.req('POST', `/api/v1/imports/${imp.id}/confirm`, { mapping: imp.suggestedMapping })); expect(r.created === 2 && r.errors.length === 1, JSON.stringify(r));
});

console.log('E11–E13 Dashboards, búsqueda, notificaciones');
await sleep(800);
await step('Dashboard de Productividad (UC-47)', async () => { const d = ok(await admin.req('GET', `/api/v1/dashboards/productivity?teamId=${ctx.team.id}`)); expect(d.kpis.completed >= 1 && d.byStatus, JSON.stringify(d.kpis)); });
await step('Dashboard de Finanzas (UC-51)', async () => { const d = ok(await ana.req('GET', `/api/v1/dashboards/finance?month=${ctx.exp.date.slice(0, 7)}`)); expect(d.trend12.length === 12 && d.byCategory.length >= 1, JSON.stringify(d.kpis)); });
await step('Búsqueda global (UC-14)', async () => { const s = ok(await admin.req('GET', '/api/v1/search?q=migraci')); expect(s.items.some((i) => i.entity === 'activity'), JSON.stringify(s)); });
await step('Exportar Excel y CSV (RF-122)', async () => {
  const x = await admin.req('GET', `/api/v1/exports/activities.xlsx?teamId=${ctx.team.id}`, undefined, { raw: true }); expect(x.status === 200 && (await x.arrayBuffer()).byteLength > 1000, `xlsx ${x.status}`);
  const c = await ana.req('GET', '/api/v1/exports/expenses.csv', undefined, { raw: true }); expect(c.status === 200 && (await c.text()).includes('Código'), 'csv');
});
await step('Notificación de asignación y mención (UC-55)', async () => { const n = ok(await ana.req('GET', '/api/v1/notifications')); expect(n.items.some((x) => x.type === 'ASSIGNED') && n.items.some((x) => x.type === 'MENTION'), n.items.map((x) => x.type).join(',')); });

console.log('Seguridad adicional');
await step('Proveedor SSO Google (configurar, listar, discovery por dominio)', async () => {
  const p = ok(await admin.req('POST', '/api/v1/admin/identity-providers', { type: 'GOOGLE', clientId: 'demo.apps.googleusercontent.com', clientSecret: 'secreto', allowedDomains: 'teamhub.local' }), 201);
  expect(p.redirectUri.includes(`/api/v1/auth/sso/${p.id}/callback`) && p.hasSecret && !('secretRef' in p && p.secretRef), 'redirect/secret');
  const en = await admin.req('PUT', `/api/v1/admin/identity-providers/${p.id}`, { enabled: true }); expect(en.data.code === 'SSO-041', 'habilitó sin probar');
  ctx.provider = p;
});
await step('MFA TOTP: activar y exigir código al ingresar (UC-06)', async () => {
  const s = ok(await ana.req('POST', '/api/v1/auth/mfa/setup')); expect(s.qrDataUrl.startsWith('data:image/png'), 'QR');
  ok(await ana.req('POST', '/api/v1/auth/mfa/verify', { code: totp(s.secret) }));
  const x = new Session(); const r = ok(await x.login(ctx.anaEmail, 'Ana#Segura2026!')); expect(r.mfaRequired && r.mfaToken, 'no pidió MFA');
  const bad = await x.req('POST', '/api/v1/auth/mfa/challenge', { mfaToken: r.mfaToken, code: '000000' }); expect(bad.status === 401, 'aceptó código malo');
  const good = ok(await x.req('POST', '/api/v1/auth/mfa/challenge', { mfaToken: r.mfaToken, code: totp(s.secret) })); expect(good.accessToken, 'sin token');
});
await step('Bloqueo tras 5 intentos fallidos (RF-003)', async () => {
  const x = new Session(); let last;
  for (let i = 0; i < 5; i++) last = await x.login(ctx.anaEmail, 'mala-clave-' + i);
  expect(last.status === 423, `status ${last.status}`);
  const r = await x.login(ctx.anaEmail, 'Ana#Segura2026!'); expect(r.status === 423 && r.data.code === 'AUTH-002', 'no bloqueó');
});
await step('Auditoría central consultable (UC-12)', async () => { await sleep(500); const a = ok(await admin.req('GET', '/api/v1/audit?limit=100')); expect(a.items.some((i) => i.service === 'finance') && a.items.some((i) => i.service === 'productivity') && a.items.some((i) => i.action === 'LOCKED'), [...new Set(a.items.map((i) => i.service + ':' + i.action))].join(',')); });

console.log(`\n${failed ? '\x1b[31m' : '\x1b[32m'}${passed} pruebas OK, ${failed} fallidas\x1b[0m\n`);
process.exit(failed ? 1 : 0);
