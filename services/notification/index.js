// Notification Service: traduce eventos de dominio en avisos in-app (tiempo real vía Server-Sent Events) y correos,
// según las preferencias de cada usuario. Incluye el resumen diario y un buzón de desarrollo para probar correos.
import { bootService, requireUser, requireInternal, notFound } from '../../packages/common/http.js';
import { idempotent } from '../../packages/common/outbox.js';
import { callService } from '../../packages/common/client.js';
import { env, isProd, PUBLIC_URL } from '../../packages/common/config.js';
import { log, logError } from '../../packages/common/logger.js';
import { todayLocal } from '../../packages/common/util.js';

const SVC = 'notification';
export const TYPES = {
  ASSIGNED: { label: 'Me asignan una actividad', inApp: true, email: true },
  MENTION: { label: 'Me mencionan en un comentario', inApp: true, email: true },
  COMMENT: { label: 'Comentarios en mis actividades', inApp: true, email: false },
  BLOCKED: { label: 'Una actividad de mi equipo se bloquea', inApp: true, email: true },
  OVERDUE: { label: 'Tengo actividades vencidas', inApp: true, email: true },
  TASK_REMINDER: { label: 'Recordatorios de pendientes', inApp: true, email: true },
  TASK_DUE_SOON: { label: 'Pendientes por vencer (24 h)', inApp: true, email: false },
  BUDGET: { label: 'Alertas de presupuesto', inApp: true, email: true },
  RECEIPT: { label: 'Problemas con boletas (antivirus)', inApp: true, email: true },
  TIMESHEET: { label: 'Hojas de tiempo (envío / aprobación)', inApp: true, email: false },
  REVIEW: { label: 'Gastos del equipo por revisar', inApp: true, email: false },
  TEAM: { label: 'Cambios en mi equipo', inApp: true, email: false },
};

const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, type varchar(20) NOT NULL, title varchar(200) NOT NULL, body varchar(500),
  link varchar(300), icon varchar(30), created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_notif_user ON notifications (user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS preferences (user_id uuid PRIMARY KEY, prefs jsonb NOT NULL DEFAULT '{}'::jsonb, daily_digest boolean NOT NULL DEFAULT false, digest_hour smallint NOT NULL DEFAULT 7, last_digest_on date);
CREATE TABLE IF NOT EXISTS mails (id bigserial PRIMARY KEY, to_addr varchar(150) NOT NULL, subject varchar(200) NOT NULL, html text NOT NULL, text_body text, template varchar(30), created_at timestamptz NOT NULL DEFAULT now(), sent boolean NOT NULL DEFAULT false, error text);
`;

// ---------- Plantillas de correo ----------
const wrap = (title, inner, cta) => `<!doctype html><html><body style="margin:0;background:#F5F7FA;font-family:Segoe UI,Inter,Arial,sans-serif;color:#2B3A4A">
<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
<table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:12px;border:1px solid #E3E8EE;overflow:hidden">
<tr><td style="background:#1F4E79;padding:18px 28px;color:#fff;font-weight:700;font-size:18px">◆ TeamHub</td></tr>
<tr><td style="padding:28px"><h1 style="font-size:20px;margin:0 0 12px">${title}</h1>${inner}
${cta ? `<p style="margin:24px 0 8px"><a href="${cta.href}" style="background:#1F4E79;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">${cta.label}</a></p>` : ''}
</td></tr><tr><td style="padding:16px 28px;font-size:12px;color:#667788;border-top:1px solid #E3E8EE">Recibes este correo por tu cuenta en TeamHub. Puedes ajustar tus avisos en Perfil › Notificaciones.</td></tr>
</table></td></tr></table></body></html>`;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const EMAILS = {
  invitation: (v) => ({ subject: 'Te invitaron a TeamHub', html: wrap(`Hola ${esc(v.name || '')}, te damos la bienvenida`, `<p>${esc(v.invitedBy || 'Tu administrador')} te invitó a TeamHub, la plataforma de productividad y finanzas de tu equipo.</p><p>Activa tu cuenta definiendo una contraseña o ingresando con tu proveedor (Microsoft, Google u otro). El enlace vence en ${v.days} días.</p>`, { href: v.link, label: 'Activar mi cuenta' }) }),
  password_reset: (v) => ({ subject: 'Restablece tu contraseña de TeamHub', html: wrap('Restablecer contraseña', `<p>Recibimos una solicitud para restablecer tu contraseña. El enlace es de un solo uso y vence en ${v.minutes} minutos.</p><p>Si no fuiste tú, ignora este correo.</p>`, { href: v.link, label: 'Definir nueva contraseña' }) }),
  account_locked: (v) => ({ subject: 'Tu cuenta de TeamHub fue bloqueada temporalmente', html: wrap('Bloqueo temporal por intentos fallidos', `<p>Detectamos 5 intentos fallidos de inicio de sesión. Por seguridad, tu cuenta quedó bloqueada ${v.minutes} minutos.</p><p>Si no fuiste tú, cambia tu contraseña y avisa a tu administrador.</p>`, { href: `${PUBLIC_URL()}/recuperar`, label: 'Restablecer contraseña' }) }),
  notification: (v) => ({ subject: v.title, html: wrap(esc(v.title), `<p>${esc(v.body || '')}</p>`, v.link ? { href: `${PUBLIC_URL()}${v.link}`, label: 'Ver en TeamHub' } : null) }),
  digest: (v) => ({ subject: `Tu resumen de TeamHub — ${v.date}`, html: wrap('Tu resumen del día', `
    ${v.overdue.length ? `<h3 style="color:#C62828;font-size:15px">Vencidas (${v.overdue.length})</h3><ul>${v.overdue.map((x) => `<li>${esc(x.code)} · ${esc(x.title)} — vencía ${esc(x.due)}</li>`).join('')}</ul>` : ''}
    ${v.today.length ? `<h3 style="font-size:15px">Para hoy (${v.today.length})</h3><ul>${v.today.map((x) => `<li>${esc(x.code)} · ${esc(x.title)}</li>`).join('')}</ul>` : ''}
    ${v.tasks.length ? `<h3 style="font-size:15px">Pendientes (${v.tasks.length})</h3><ul>${v.tasks.map((x) => `<li>${esc(x.title)}</li>`).join('')}</ul>` : ''}
    ${v.alerts?.length ? `<h3 style="font-size:15px">Alertas</h3><ul>${v.alerts.map((x) => `<li>${esc(x.title)}</li>`).join('')}</ul>` : ''}`, { href: `${PUBLIC_URL()}/inicio`, label: 'Abrir Mi día' }) }),
};

export async function start() {
  let transporter = null;
  if (env('SMTP_URL', '')) {
    const nodemailer = (await import('nodemailer')).default;
    transporter = nodemailer.createTransport(env('SMTP_URL'));
  }
  const devMailbox = env('DEV_MAILBOX', isProd() ? 'false' : 'true') === 'true';

  return bootService({
    name: SVC, schema: 'notif', migrations: MIGRATIONS,
    setup: async ({ app, db, bus }) => {
      const streams = new Map(); // userId -> Set(res)
      const userCache = new Map();
      async function getUser(id) {
        const c = userCache.get(id);
        if (c && Date.now() - c.at < 300000) return c.u;
        try { const u = await callService('user', 'GET', `/internal/users/${id}`); userCache.set(id, { at: Date.now(), u }); return u; } catch { return null; }
      }
      async function prefsOf(userId) {
        const { rows } = await db.query('SELECT * FROM preferences WHERE user_id=$1', [userId]);
        const p = rows[0]?.prefs || {};
        return { prefs: Object.fromEntries(Object.entries(TYPES).map(([k, d]) => [k, { inApp: p[k]?.inApp ?? d.inApp, email: p[k]?.email ?? d.email }])), dailyDigest: rows[0]?.daily_digest ?? false, digestHour: rows[0]?.digest_hour ?? 7 };
      }
      async function sendMail(to, template, vars) {
        const m = EMAILS[template](vars);
        let sent = false; let error = null;
        if (transporter) {
          try { await transporter.sendMail({ from: env('MAIL_FROM', 'TeamHub <no-reply@teamhub.local>'), to, subject: m.subject, html: m.html }); sent = true; } catch (e) { error = e.message; logError(SVC, e); }
        } else {
          log(SVC, `✉  correo (modo desarrollo) → ${to}: ${m.subject}${vars.link ? `  ${vars.link}` : ''}`);
        }
        if (devMailbox || error) await db.query('INSERT INTO mails (to_addr, subject, html, template, sent, error) VALUES ($1,$2,$3,$4,$5,$6)', [to, m.subject, m.html, template, sent, error]);
      }
      function push(userId, payload) {
        for (const res of streams.get(userId) || []) res.write(`event: notification\ndata: ${JSON.stringify(payload)}\n\n`);
      }
      async function notify(userIds, type, { title, body, link, icon }) {
        for (const uid of new Set(userIds.filter(Boolean))) {
          const { prefs } = await prefsOf(uid);
          const p = prefs[type] || { inApp: true, email: false };
          if (p.inApp) {
            const { rows } = await db.query('INSERT INTO notifications (user_id, type, title, body, link, icon) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [uid, type, title.slice(0, 200), body?.slice(0, 500), link, icon]);
            push(uid, mapN(rows[0]));
          }
          if (p.email) {
            const u = await getUser(uid);
            if (u?.email && u.status !== 'INACTIVE') await sendMail(u.email, 'notification', { title, body, link });
          }
        }
      }
      const mapN = (n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, link: n.link, icon: n.icon, createdAt: n.created_at, readAt: n.read_at });

      // ---------- API ----------
      app.get('/api/v1/notifications', requireUser, async (req, res) => {
        const { rows } = await db.query(`SELECT * FROM notifications WHERE user_id=$1 AND ($2::boolean IS NOT TRUE OR read_at IS NULL) ORDER BY created_at DESC LIMIT $3`, [req.user.sub, req.query.unread === 'true', Math.min(+req.query.limit || 30, 100)]);
        const { rows: c } = await db.query('SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND read_at IS NULL', [req.user.sub]);
        res.json({ items: rows.map(mapN), unread: c[0].n });
      });
      app.get('/api/v1/notifications/stream', requireUser, (req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`event: ready\ndata: {}\n\n`);
        const set = streams.get(req.user.sub) || new Set();
        set.add(res); streams.set(req.user.sub, set);
        const ping = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(ping); set.delete(res); });
      });
      app.post('/api/v1/notifications/read-all', requireUser, async (req, res) => {
        await db.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [req.user.sub]);
        res.json({ ok: true });
      });
      app.post('/api/v1/notifications/:id/read', requireUser, async (req, res) => {
        await db.query('UPDATE notifications SET read_at=COALESCE(read_at, now()) WHERE id=$1 AND user_id=$2', [req.params.id, req.user.sub]);
        res.json({ ok: true });
      });
      app.delete('/api/v1/notifications/:id', requireUser, async (req, res) => {
        await db.query('DELETE FROM notifications WHERE id=$1 AND user_id=$2', [req.params.id, req.user.sub]);
        res.status(204).end();
      });
      app.get('/api/v1/notification-preferences', requireUser, async (req, res) => {
        const p = await prefsOf(req.user.sub);
        res.json({ ...p, types: Object.fromEntries(Object.entries(TYPES).map(([k, d]) => [k, d.label])) });
      });
      app.put('/api/v1/notification-preferences', requireUser, async (req, res) => {
        const prefs = {};
        for (const k of Object.keys(TYPES)) if (req.body.prefs?.[k]) prefs[k] = { inApp: !!req.body.prefs[k].inApp, email: !!req.body.prefs[k].email };
        const hour = Math.min(23, Math.max(0, parseInt(req.body.digestHour ?? 7) || 7));
        await db.query('INSERT INTO preferences (user_id, prefs, daily_digest, digest_hour) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id) DO UPDATE SET prefs=$2, daily_digest=$3, digest_hour=$4', [req.user.sub, JSON.stringify(prefs), !!req.body.dailyDigest, hour]);
        res.json(await prefsOf(req.user.sub));
      });
      if (devMailbox) {
        // Solo desarrollo: permite ver invitaciones / restablecimientos sin servidor SMTP.
        app.get('/api/v1/dev/mailbox', async (req, res) => {
          const { rows } = await db.query('SELECT id, to_addr, subject, template, html, created_at FROM mails WHERE ($1::text IS NULL OR to_addr=$1) ORDER BY id DESC LIMIT 50', [req.query.to || null]);
          if (req.query.format === 'html' && rows[0]) return res.type('html').send(rows[0].html);
          res.json({ items: rows.map((m) => ({ id: m.id, to: m.to_addr, subject: m.subject, template: m.template, createdAt: m.created_at, links: [...m.html.matchAll(/href="([^"]+)"/g)].map((x) => x[1]) })) });
        });
      }

      // ---------- Resumen diario (UC-56) ----------
      app.post('/internal/jobs/digest', requireInternal, async (_req, res) => {
        const hour = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Lima', hour: 'numeric', hourCycle: 'h23' }).format(new Date());
        const today = todayLocal();
        const { rows } = await db.query('SELECT user_id FROM preferences WHERE daily_digest AND digest_hour <= $1 AND (last_digest_on IS NULL OR last_digest_on < $2)', [hour, today]);
        let sent = 0;
        for (const r of rows) {
          const u = await getUser(r.user_id);
          if (!u?.email || u.status !== 'ACTIVE') continue;
          const d = await callService('analytics', 'GET', `/internal/digest/${r.user_id}`).catch(() => null);
          if (!d) continue;
          const { rows: alerts } = await db.query("SELECT title FROM notifications WHERE user_id=$1 AND type IN ('BUDGET','RECEIPT') AND created_at > now() - interval '1 day'", [r.user_id]);
          if (d.overdue.length || d.today.length || d.tasks.length || alerts.length) { await sendMail(u.email, 'digest', { ...d, alerts, date: today }); sent++; }
          await db.query('UPDATE preferences SET last_digest_on=$2 WHERE user_id=$1', [r.user_id, today]);
        }
        res.json({ candidates: rows.length, sent });
      });

      // ---------- Eventos ----------
      const money = (n) => `S/ ${Number(n || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      await bus.subscribe(['auth.email_requested', 'activity.assigned', 'activity.blocked', 'activity.overdue', 'activity.reassignment_needed', 'comment.created', 'task.reminder', 'task.due_soon',
        'budget.threshold_reached', 'receipt.quarantined', 'timesheet.*', 'transaction.pending_review', 'team.member_added'], idempotent(db, async (evt) => {
        const d = evt.data;
        switch (evt.type) {
          case 'auth.email_requested': return sendMail(d.to, d.template, d.vars || {});
          case 'activity.assigned': return notify(d.userIds, 'ASSIGNED', { title: `${d.by || 'Alguien'} te asignó ${d.code}`, body: d.title, link: `/productividad/actividades?id=${d.activityId}`, icon: 'assign' });
          case 'activity.blocked': return notify([d.leaderId], 'BLOCKED', { title: `${d.code} está bloqueada`, body: `${d.title}. Motivo: ${d.reason || '—'} (por ${d.by})`, link: `/productividad/actividades?id=${d.activityId}`, icon: 'blocked' });
          case 'activity.overdue': return notify([d.ownerId], 'OVERDUE', { title: `${d.code} está vencida`, body: `${d.title} — vencía el ${d.dueDate}`, link: `/productividad/actividades?id=${d.activityId}`, icon: 'overdue' });
          case 'activity.reassignment_needed': return notify([d.leaderId], 'TEAM', { title: `Hay ${d.count} actividades por reasignar`, body: 'Un integrante del equipo fue desactivado y tenía actividades abiertas.', link: `/productividad/actividades?ownerId=${d.userId}`, icon: 'team' });
          case 'comment.created':
            await notify(d.mentions, 'MENTION', { title: `${d.authorName} te mencionó en ${d.code}`, body: d.excerpt, link: `/productividad/actividades?id=${d.activityId}&tab=comentarios`, icon: 'mention' });
            return notify(d.watchers, 'COMMENT', { title: `Nuevo comentario en ${d.code}`, body: `${d.authorName}: ${d.excerpt}`, link: `/productividad/actividades?id=${d.activityId}&tab=comentarios`, icon: 'comment' });
          case 'task.reminder': return notify([d.userId], 'TASK_REMINDER', { title: `Recordatorio: ${d.title}`, body: d.dueAt ? `Vence ${new Date(d.dueAt).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'medium', timeStyle: 'short' })}` : '', link: '/productividad/pendientes', icon: 'reminder' });
          case 'task.due_soon': return notify([d.userId], 'TASK_DUE_SOON', { title: `Por vencer: ${d.title}`, body: `Vence ${new Date(d.dueAt).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'medium', timeStyle: 'short' })}`, link: '/productividad/pendientes', icon: 'clock' });
          case 'budget.threshold_reached': {
            const month = new Date(Date.UTC(d.year, d.month - 1, 15)).toLocaleString('es-PE', { month: 'long' });
            const msg = { title: `${d.categoryName} llegó al ${d.consumption}% de tu presupuesto de ${month}`, body: `Gastado ${money(d.spent)} de ${money(d.planned)} (umbral ${d.threshold}%).`, link: `/finanzas/presupuesto${d.teamId ? `?scope=TEAM&teamId=${d.teamId}` : ''}`, icon: 'budget' };
            if (d.scope === 'PERSONAL') return notify([d.ownerId], 'BUDGET', msg);
            const t = await callService('user', 'GET', `/internal/teams/${d.teamId}`).catch(() => null);
            return notify(t?.finManagerIds?.length ? t.finManagerIds : [t?.leaderId], 'BUDGET', { ...msg, title: msg.title.replace('tu presupuesto', `el presupuesto de ${t?.name || 'tu equipo'}`) });
          }
          case 'receipt.quarantined': return notify([d.ownerId], 'RECEIPT', { title: 'Boleta puesta en cuarentena', body: `El archivo "${d.fileName}" fue bloqueado por el antivirus. Sube una copia limpia.`, link: '/finanzas/boletas', icon: 'shield' });
          case 'timesheet.submitted': return notify(d.leaderIds, 'TIMESHEET', { title: `${d.userName} envió su hoja de tiempo`, body: `Semana ${d.week}`, link: '/productividad/tiempo?vista=equipo', icon: 'time' });
          case 'timesheet.approved': return notify([d.userId], 'TIMESHEET', { title: `Tu hoja de tiempo ${d.week} fue aprobada`, body: `Aprobada por ${d.by}`, link: '/productividad/tiempo', icon: 'check' });
          case 'timesheet.rejected': return notify([d.userId], 'TIMESHEET', { title: `Tu hoja de tiempo ${d.week} fue rechazada`, body: d.comment || '', link: '/productividad/tiempo', icon: 'alert' });
          case 'transaction.pending_review': {
            const t = await callService('user', 'GET', `/internal/teams/${d.teamId}`).catch(() => null);
            return notify(t?.finManagerIds || [], 'REVIEW', { title: `Nuevo gasto del equipo por revisar (${d.code})`, body: `${money(d.amountPen)} — registrado por ${d.by}`, link: `/finanzas/gastos?scope=TEAM&teamId=${d.teamId}&status=PENDING_REVIEW`, icon: 'review' });
          }
          case 'team.member_added': return notify([d.userId], 'TEAM', { title: 'Te agregaron a un equipo', body: 'Ya puedes ver y registrar actividades del equipo.', link: '/productividad/dashboard', icon: 'team' });
          default: return null;
        }
      }));
    },
  });
}

if (import.meta.url === `file://${process.argv[1]}`) start();
