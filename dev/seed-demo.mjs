// Carga datos de demostración a través del API (mismos flujos que un usuario real): equipo, integrantes
// invitados y activados, proyectos, actividades recurrentes y a demanda, pendientes, tiempo, gastos de 6 meses,
// ingresos, presupuesto y una boleta. Uso: npm run seed   (con `npm run dev` en ejecución)
const BASE = process.env.API_URL || 'http://localhost:8080';
const ADMIN = { email: process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@teamhub.local', password: process.env.BOOTSTRAP_ADMIN_PASSWORD || 'TeamHub#Admin2026' };
const DEMO_PASSWORD = 'Demo#TeamHub2026';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class S {
  constructor() { this.cookie = ''; this.token = ''; }
  async req(method, path, body) {
    const h = { 'x-requested-with': 'teamhub' };
    if (this.token) h.authorization = `Bearer ${this.token}`;
    if (this.cookie) h.cookie = this.cookie;
    if (body !== undefined && !(body instanceof FormData)) h['content-type'] = 'application/json';
    const r = await fetch(BASE + '/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie?.() || []) if (c.startsWith('th_rt=')) this.cookie = c.split(';')[0];
    const t = await r.text(); const d = t ? JSON.parse(t) : null;
    if (!r.ok) throw new Error(`${method} ${path} → ${r.status} ${d?.title || t}`);
    return d;
  }
  async login(email, password) { const d = await this.req('POST', '/auth/login', { email, password }); this.token = d.accessToken; return d; }
  async refresh() { const d = await this.req('POST', '/auth/refresh'); this.token = d.accessToken; }
}
const iso = (d) => d.toISOString().slice(0, 10);
const today = new Date(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date()) + 'T12:00:00Z');
const day = (n) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const rnd = (a, b) => Math.round((a + Math.random() * (b - a)) * 100) / 100;
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

const admin = new S();
await admin.login(ADMIN.email, ADMIN.password);
const me = await admin.req('GET', '/me');
const teams = await admin.req('GET', '/teams');
if (teams.items.some((t) => t.name === 'Operaciones TI')) { console.log('Los datos de demostración ya existen.'); process.exit(0); }
console.log('→ Creando equipo e integrantes…');
const team = await admin.req('POST', '/teams', { name: 'Operaciones TI', description: 'Soporte, infraestructura y servicios de TI', leaderId: me.id, memberIds: [] });
const people = [
  ['ana.torres@teamhub.local', 'Ana Torres', 'Analista de servicios', ['MEMBER']],
  ['luis.perez@teamhub.local', 'Luis Pérez', 'Especialista de infraestructura', ['MEMBER']],
  ['rosa.diaz@teamhub.local', 'Rosa Díaz', 'Analista de seguridad', ['MEMBER']],
  ['carla.ruiz@teamhub.local', 'Carla Ruiz', 'Coordinadora administrativa', ['MEMBER', 'FIN_MANAGER']],
];
const users = {};
for (const [email, fullName, jobTitle, roles] of people) {
  const u = await admin.req('POST', '/users', { email, fullName, jobTitle, roles, teamIds: [team.id] });
  users[email] = u;
}
await sleep(1500);
const mb = await admin.req('GET', '/dev/mailbox');
for (const [email] of people) {
  const link = mb.items.find((m) => m.to === email && m.template === 'invitation')?.links[0];
  if (!link) continue;
  const s = new S();
  await s.req('POST', '/auth/invitations/accept', { token: new URL(link).searchParams.get('token'), password: DEMO_PASSWORD });
}
await sleep(600); await admin.refresh();
const ids = Object.fromEntries(Object.entries(users).map(([e, u]) => [e.split('.')[0], u.id]));
ids.admin = me.id;

console.log('→ Proyectos, etiquetas y actividades…');
const pSec = await admin.req('POST', '/projects', { teamId: team.id, name: 'Seguridad', color: '#C62828' });
const pInf = await admin.req('POST', '/projects', { teamId: team.id, name: 'Infraestructura', color: '#2E75B6' });
const pSrv = await admin.req('POST', '/projects', { teamId: team.id, name: 'Servicios TI', color: '#16A085' });
const tagAcc = await admin.req('POST', '/tags', { teamId: team.id, name: 'accesos' });
const tagSla = await admin.req('POST', '/tags', { teamId: team.id, name: 'sla' });
const tagDr = await admin.req('POST', '/tags', { teamId: team.id, name: 'drp' });
const rec = [
  ['Revisión de accesos', 'FREQ=WEEKLY;BYDAY=MO,FR', ids.luis, pSec.id, [tagAcc.id], 'HIGH', 60],
  ['Monitoreo de backups', 'FREQ=DAILY', ids.rosa, pInf.id, [tagDr.id], 'MEDIUM', 20],
  ['Informe mensual de SLA', 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', ids.ana, pSrv.id, [tagSla.id], 'CRITICAL', 240],
  ['Comité semanal de cambios', 'FREQ=WEEKLY;BYDAY=WE', ids.admin, pSrv.id, [], 'MEDIUM', 60],
];
for (const [title, rule, owner, projectId, tagIds, priority, est] of rec) {
  await admin.req('POST', '/activities', { type: 'RECURRENT', title, recurrenceRule: rule, startDate: day(-21), teamId: team.id, ownerId: owner, projectId, tagIds, priority, estimatedMinutes: est });
}
const od = [
  ['Migración de file server', ids.luis, pInf.id, 'HIGH', -10, 4, 'IN_PROGRESS', 480],
  ['Renovación de certificados SSL', ids.rosa, pSec.id, 'HIGH', -6, -1, 'BLOCKED', 120],
  ['Actualizar inventario de servidores', ids.luis, pInf.id, 'MEDIUM', -3, 6, 'PENDING', 180],
  ['Parches de seguridad Windows', ids.rosa, pSec.id, 'CRITICAL', -12, -5, 'DONE', 240],
  ['Prueba de DRP semestral', ids.admin, pInf.id, 'HIGH', -2, 9, 'PENDING', 600],
  ['Configurar VPN para proveedor', ids.ana, pSec.id, 'MEDIUM', -8, -2, 'IN_PROGRESS', 90],
  ['Alta masiva de usuarios', ids.ana, pSrv.id, 'LOW', -15, -9, 'DONE', 120],
  ['Encuesta de satisfacción de servicio', ids.carla, pSrv.id, 'LOW', -1, 12, 'PENDING', 60],
];
const created = [];
for (const [title, owner, projectId, priority, s, e, status, est] of od) {
  const a = await admin.req('POST', '/activities', { type: 'ON_DEMAND', title, teamId: team.id, ownerId: owner, projectId, priority, startDate: day(s), endDate: day(e), estimatedMinutes: est, assigneeIds: owner === ids.luis ? [ids.rosa] : [] });
  created.push(a);
  if (status === 'IN_PROGRESS' || status === 'DONE' || status === 'BLOCKED') await admin.req('POST', `/activities/${a.id}/transitions`, { event: 'start' });
  if (status === 'DONE') await admin.req('POST', `/activities/${a.id}/transitions`, { event: 'complete' });
  if (status === 'BLOCKED') await admin.req('POST', `/activities/${a.id}/transitions`, { event: 'block', reason: 'Espera de respuesta del proveedor' });
}
await admin.req('POST', `/activities/${created[0].id}/comments`, { body: '@Luis recuerda coordinar la ventana de mantenimiento con el negocio.', mentions: [ids.luis] });
// Completar algunas ocurrencias pasadas
const wi = await admin.req('GET', `/work-items?teamId=${team.id}&from=${day(-14)}&to=${day(0)}`);
for (const it of wi.items.filter((x) => x.kind === 'occurrence' && x.date < day(0)).slice(0, 12)) {
  await admin.req('POST', `/occurrences/${it.id}/transitions`, { to: 'DONE' }).catch(() => {});
}

console.log('→ Pendientes y registro de tiempo…');
for (const t of ['Enviar informe de incidentes mañana 10am !alta', 'Revisar contrato de soporte viernes #Seguridad', 'Llamar al proveedor de enlaces hoy 4pm', 'Preparar presentación del comité !media', 'Actualizar matriz RACI del DRP']) await admin.req('POST', '/tasks/quick', { text: t });
for (let i = 0; i < 5; i++) for (const a of created.slice(0, 3)) await admin.req('POST', '/time-entries', { activityId: a.id, minutes: pick([30, 45, 60, 90, 120]), workDate: day(-i) }).catch(() => {});

console.log('→ Finanzas (6 meses de movimientos)…');
const cats = (await admin.req('GET', '/categories')).items;
const cat = (name) => cats.find((c) => c.name === name)?.id;
const spend = [
  ['Supermercado', 'Plaza Vea', [120, 260], 4], ['Restaurantes', 'La Lucha Sanguchería', [25, 70], 4], ['Delivery', 'Rappi', [30, 55], 2],
  ['Taxi / apps', 'Taxi Satelital', [12, 45], 5], ['Combustible', 'Primax', [80, 150], 2], ['Streaming', 'Netflix', [44.9, 44.9], 1],
  ['Cine y eventos', 'Cineplanet', [25, 60], 1], ['Luz', 'Luz del Sur', [110, 160], 1], ['Internet', 'Movistar', [129, 129], 1],
  ['Farmacia', 'Inkafarma', [20, 80], 1], ['Alquiler', 'Inmobiliaria Miraflores', [1500, 1500], 1], ['Cursos', 'Platzi', [0, 0], 0],
];
for (let m = 5; m >= 0; m--) {
  const base = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - m, 1));
  const maxDay = m === 0 ? today.getUTCDate() : 28;
  await admin.req('POST', '/incomes', { amount: 6500, date: iso(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), Math.min(maxDay, 1)))), categoryId: cat('Sueldo'), incomeSource: 'Sueldo', payer: 'Empresa' });
  if (m % 2 === 0) await admin.req('POST', '/incomes', { amount: rnd(400, 900), date: iso(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), Math.min(maxDay, 15)))), categoryId: cat('Honorarios'), incomeSource: 'Honorarios' });
  for (const [sub, vendor, [a, b], n] of spend) {
    for (let i = 0; i < n; i++) {
      const d = 1 + Math.floor(Math.random() * maxDay);
      await admin.req('POST', '/expenses', { amount: rnd(a, b), date: iso(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), d))), categoryId: cat(sub), vendor, paymentMethod: pick(['CASH', 'DEBIT_CARD', 'CREDIT_CARD', 'WALLET']) });
    }
  }
}
const ym = iso(today).slice(0, 7).split('-');
await admin.req('PUT', `/budgets/PERSONAL/${+ym[0]}/${+ym[1]}`, { expectedIncome: 6800, lines: [['Alimentación', 1000], ['Transporte', 300], ['Ocio', 200], ['Vivienda', 1600], ['Servicios', 300], ['Salud', 150]].map(([n, p]) => ({ categoryId: cat(n), planned: p })) });
// Gastos del equipo
const carla = new S(); await carla.login('carla.ruiz@teamhub.local', DEMO_PASSWORD);
for (const [sub, vendor, amt] of [['Útiles', 'Tai Loy', 180], ['Software', 'Microsoft', 650], ['Movilidad laboral', 'Taxi Satelital', 45], ['Viáticos', 'Hotel Costa del Sol', 820]]) {
  await carla.req('POST', '/expenses', { scope: 'TEAM', teamId: team.id, amount: amt, date: day(-Math.floor(Math.random() * 10)), categoryId: cat(sub), vendor, paymentMethod: 'CREDIT_CARD' });
}
await carla.req('PUT', `/budgets/TEAM/${+ym[0]}/${+ym[1]}?teamId=${team.id}`, { teamId: team.id, lines: [{ categoryId: cat('Trabajo / Oficina'), planned: 2000 }] });
const anaS = new S(); await anaS.login('ana.torres@teamhub.local', DEMO_PASSWORD);
await anaS.req('POST', '/expenses', { scope: 'TEAM', teamId: team.id, amount: 64.5, date: day(-1), categoryId: cat('Movilidad laboral'), vendor: 'Uber', description: 'Visita a sede San Isidro' });

console.log(`\n✔ Datos de demostración listos.\n  Admin: ${ADMIN.email} / ${ADMIN.password}\n  Integrantes (contraseña ${DEMO_PASSWORD}): ${people.map((p) => p[0]).join(', ')}\n`);
