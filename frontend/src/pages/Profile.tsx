import React, { useEffect, useState } from 'react';
import { NavLink, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Bell, Camera, CheckCircle2, KeyRound, Laptop, Link2, LogOut, Monitor, Moon, Palette, ShieldCheck, Smartphone, Sun, Trash2, User } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { Avatar, Button, Card, Chip, Field, Input, Segmented, Select, SkeletonRows, Switch, cx } from '../ui/core';
import { useConfirm, useToast } from '../ui/overlay';
import { TeamSelect } from '../ui/pickers';
import { del, errMsg, get, patch, post, put } from '../lib/api';
import { ProviderLogo } from '../lib/icons';
import { dateTime, timeAgo } from '../lib/format';
import { PasswordInput, PasswordStrength } from './auth/AuthPages';

const TABS = [['perfil', 'Perfil', User], ['preferencias', 'Preferencias', Palette], ['seguridad', 'Seguridad', ShieldCheck], ['notificaciones', 'Notificaciones', Bell]] as const;

export default function Profile() {
  const { tab = 'perfil' } = useParams();
  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <h1 className="mb-3">Mi cuenta</h1>
      <nav className="tabs" role="tablist">
        {TABS.map(([k, l, I]) => (
          <NavLink key={k} to={`/perfil/${k}`} role="tab" aria-selected={tab === k} className={cx('tab', tab === k && 'active')}><I size={15} />{l}{tab === k && <motion.span layoutId="profile-tab" className="tab-underline" />}</NavLink>
        ))}
      </nav>
      <AnimatePresence mode="wait">
        <motion.div key={tab} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2 }}>
          {tab === 'perfil' && <ProfileTab />}
          {tab === 'preferencias' && <PrefsTab />}
          {tab === 'seguridad' && <SecurityTab />}
          {tab === 'notificaciones' && <NotifTab />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function ProfileTab() {
  const { me, reload } = useAuth(); const toast = useToast(); const qc = useQueryClient();
  const [f, setF] = useState({ fullName: me?.fullName || '', jobTitle: me?.jobTitle || '', avatarUrl: me?.avatarUrl || '' });
  const [busy, setBusy] = useState(false);
  const pick = (file?: File) => {
    if (!file) return;
    const img = new Image(); const r = new FileReader();
    r.onload = () => { img.onload = () => { const c = document.createElement('canvas'); const s = 160; c.width = s; c.height = s; const ctx = c.getContext('2d')!; const m = Math.min(img.width, img.height); ctx.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, s, s); setF((x) => ({ ...x, avatarUrl: c.toDataURL('image/jpeg', 0.85) })); }; img.src = r.result as string; };
    r.readAsDataURL(file);
  };
  return (
    <Card>
      <div className="row gap-4 mb-4">
        <label style={{ position: 'relative', cursor: 'pointer' }} title="Cambiar foto">
          <motion.div whileHover={{ scale: 1.05 }}><Avatar name={f.fullName} url={f.avatarUrl} size="lg" /></motion.div>
          <span style={{ position: 'absolute', right: -2, bottom: -2, background: 'var(--c-primary)', color: '#fff', borderRadius: '50%', width: 26, height: 26, display: 'grid', placeItems: 'center', border: '2px solid var(--c-surface)' }}><Camera size={13} /></span>
          <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        </label>
        <div><h2>{me?.fullName}</h2><div className="muted small">{me?.email}</div><div className="row wrap mt-2">{me?.roles.map((r) => <Chip key={r} sm tone="info">{r}</Chip>)}{me?.teams.map((t) => <Chip key={t.id} sm tone="outline">{t.name}</Chip>)}</div></div>
      </div>
      <div className="grid grid-2">
        <Field label="Nombre completo">{(id) => <Input id={id} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} />}</Field>
        <Field label="Cargo">{(id) => <Input id={id} value={f.jobTitle} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} />}</Field>
      </div>
      <div className="row end mt-4">
        {f.avatarUrl && <Button variant="subtle" onClick={() => setF({ ...f, avatarUrl: '' })}>Quitar foto</Button>}
        <Button variant="primary" loading={busy} onClick={async () => { setBusy(true); try { await patch('/me', { ...f, avatarUrl: f.avatarUrl || null }); await reload(); qc.invalidateQueries({ queryKey: ['directory'] }); toast.success('Perfil actualizado'); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Guardar</Button>
      </div>
    </Card>
  );
}

function PrefsTab() {
  const { me, savePrefs } = useAuth(); const toast = useToast();
  const p = me?.preferences || {};
  const save = async (x: any) => { try { await savePrefs(x); toast.success('Preferencia guardada', { ms: 2000 }); } catch (e) { toast.error(errMsg(e)); } };
  return (
    <div className="col gap-4">
      <Card title="Apariencia">
        <Field label="Tema">{() => <Segmented id="theme" value={p.theme || 'system'} onChange={(v) => save({ theme: v })} options={[{ value: 'light', label: 'Claro', icon: <Sun size={14} /> }, { value: 'dark', label: 'Oscuro', icon: <Moon size={14} /> }, { value: 'system', label: 'Sistema', icon: <Monitor size={14} /> }]} />}</Field>
        <div className="mt-4"><Switch checked={!!p.reduceMotion} onChange={(v) => save({ reduceMotion: v })} label="Reducir animaciones" /></div>
      </Card>
      <Card title="Inicio y valores por defecto">
        <div className="grid grid-2">
          <Field label="Módulo al ingresar">{(id) => <Select id={id} value={p.defaultModule || 'inicio'} onChange={(e) => save({ defaultModule: e.target.value })}><option value="inicio">Inicio (Mi día)</option><option value="productividad">Dashboard de Productividad</option><option value="finanzas">Dashboard de Finanzas</option></Select>}</Field>
          <Field label="Equipo por defecto">{(id) => <TeamSelect id={id} value={p.defaultTeamId || ''} onChange={(v) => save({ defaultTeamId: v || null })} allowAll allLabel="Ninguno" />}</Field>
        </div>
      </Card>
    </div>
  );
}

export function MfaSetup({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [setup, setSetup] = useState<any>(null);
  const [code, setCode] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { post('/auth/mfa/setup').then(setSetup).catch((e) => setErr(errMsg(e))); }, []);
  return (
    <div className="row top gap-5 wrap">
      {setup ? <motion.img src={setup.qrDataUrl} alt="Código QR para la app de autenticación" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} style={{ width: 180, height: 180, borderRadius: 12, border: '1px solid var(--c-border)', background: '#fff' }} /> : <div className="skeleton" style={{ width: 180, height: 180 }} />}
      <div className="col gap-3 grow" style={{ minWidth: 240 }}>
        <ol className="small" style={{ paddingLeft: 18, margin: 0, lineHeight: 1.8 }}><li>Instala Microsoft Authenticator, Google Authenticator u otra app TOTP.</li><li>Escanea el código QR (o ingresa la clave manual).</li><li>Escribe el código de 6 dígitos que muestra la app.</li></ol>
        {setup && <div className="xs muted">Clave manual: <code style={{ userSelect: 'all' }}>{setup.secret.match(/.{1,4}/g).join(' ')}</code></div>}
        <Field label="Código de verificación" error={err}>{(id) => <Input id={id} inputMode="numeric" maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); setErr(null); }} style={{ fontSize: 20, letterSpacing: 6, maxWidth: 180 }} invalid={!!err} />}</Field>
        <Button variant="primary" loading={busy} disabled={code.length !== 6} onClick={async () => { setBusy(true); try { await post('/auth/mfa/verify', { code }); toast.success('Verificación en dos pasos activada'); onDone(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(false); } }} style={{ alignSelf: 'flex-start' }}>Activar MFA</Button>
      </div>
    </div>
  );
}

export function ChangePassword({ onDone, requireCurrent = true }: { onDone?: () => void; requireCurrent?: boolean }) {
  const { me } = useAuth(); const toast = useToast();
  const [f, setF] = useState({ current: '', next: '', confirm: '' }); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  return (
    <form className="col gap-3" style={{ maxWidth: 420 }} onSubmit={async (e) => {
      e.preventDefault(); if (f.next !== f.confirm) { setErr('Las contraseñas no coinciden.'); return; }
      setBusy(true); setErr(null);
      try { await put('/auth/password', { currentPassword: f.current, newPassword: f.next }); toast.success('Contraseña actualizada', { body: 'Cerramos tus otras sesiones.' }); setF({ current: '', next: '', confirm: '' }); onDone?.(); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
    }}>
      {err && <div className="banner bad">{err}</div>}
      {requireCurrent && <Field label="Contraseña actual">{(id) => <PasswordInput id={id} value={f.current} onChange={(v: string) => setF({ ...f, current: v })} />}</Field>}
      <Field label="Nueva contraseña">{(id) => <PasswordInput id={id} value={f.next} onChange={(v: string) => setF({ ...f, next: v })} autoComplete="new-password" />}</Field>
      <PasswordStrength password={f.next} email={me?.email} />
      <Field label="Confirmar" error={f.confirm && f.confirm !== f.next ? 'No coincide' : null}>{(id) => <PasswordInput id={id} value={f.confirm} onChange={(v: string) => setF({ ...f, confirm: v })} autoComplete="new-password" />}</Field>
      <Button type="submit" variant="primary" loading={busy} disabled={!f.next || f.next !== f.confirm} style={{ alignSelf: 'flex-start' }}>Cambiar contraseña</Button>
    </form>
  );
}

function SecurityTab() {
  const { logout, settings, isAdmin } = useAuth(); const toast = useToast(); const confirm = useConfirm(); const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const sec = useQuery({ queryKey: ['security'], queryFn: () => get('/auth/security') });
  const ids = useQuery({ queryKey: ['identities'], queryFn: () => get('/me/identities') });
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => get('/auth/sessions') });
  const [mfaOpen, setMfaOpen] = useState(false);
  const [disableCode, setDisableCode] = useState('');
  useEffect(() => { const v = sp.get('vinculado'); if (v) { toast.success(`Cuenta de ${v} vinculada`); ids.refetch(); sp.delete('vinculado'); setSp(sp, { replace: true }); } }, [sp]); // eslint-disable-line
  const linked = ids.data?.items || [];
  const available = (ids.data?.available || []).filter((a: any) => !linked.some((l: any) => l.providerId === a.id));
  return (
    <div className="col gap-4">
      <Card title={<><KeyRound size={16} /> Contraseña</>} sub={sec.data?.passwordChangedAt ? `Último cambio: ${dateTime(sec.data.passwordChangedAt)}` : sec.data && !sec.data.hasPassword ? 'Ingresas solo con SSO. Puedes definir una contraseña como respaldo.' : undefined}>
        <ChangePassword requireCurrent={sec.data?.hasPassword !== false} onDone={() => sec.refetch()} />
      </Card>
      <Card title={<><ShieldCheck size={16} /> Verificación en dos pasos (MFA)</>} actions={sec.data && <Chip tone={sec.data.mfaEnabled ? 'ok' : 'warn'}>{sec.data.mfaEnabled ? 'Activada' : 'Desactivada'}</Chip>}>
        {sec.data?.mfaEnabled ? (
          <div className="row wrap"><span className="small muted grow">Se pedirá un código de tu app de autenticación al ingresar con contraseña.</span>
            {!(isAdmin && settings?.mfaRequiredForAdmins) && <><Input placeholder="Código actual" value={disableCode} onChange={(e) => setDisableCode(e.target.value.replace(/\D/g, ''))} maxLength={6} style={{ width: 140 }} aria-label="Código para desactivar" />
              <Button variant="danger-subtle" disabled={disableCode.length !== 6} onClick={async () => { try { await post('/auth/mfa/disable', { code: disableCode }); toast.success('MFA desactivada'); setDisableCode(''); sec.refetch(); } catch (e) { toast.error(errMsg(e)); } }}>Desactivar</Button></>}</div>
        ) : mfaOpen ? <MfaSetup onDone={() => { setMfaOpen(false); sec.refetch(); }} /> : (
          <div className="row"><span className="small muted grow">Agrega una capa extra de seguridad con un código temporal (TOTP).</span><Button variant="primary" onClick={() => setMfaOpen(true)}>Configurar</Button></div>
        )}
      </Card>
      <Card title={<><Link2 size={16} /> Cuentas vinculadas (SSO)</>} sub="Ingresa con Microsoft, Google u otro proveedor habilitado por tu organización.">
        {ids.isLoading ? <SkeletonRows rows={2} /> : (
          <div className="col gap-2">
            {linked.map((l: any) => (
              <motion.div key={l.id} layout className="upload-item"><ProviderLogo type={l.type} size={20} /><div className="grow"><b className="small">{l.displayName}</b><div className="xs muted">{l.email} · vinculada {timeAgo(l.linkedAt)}{l.lastLoginAt && ` · último uso ${timeAgo(l.lastLoginAt)}`}</div></div>
                <Button size="sm" variant="danger-subtle" onClick={async () => { if (await confirm({ title: `¿Desvincular ${l.displayName}?`, danger: true, confirmLabel: 'Desvincular' })) { try { await del(`/me/identities/${l.id}`); ids.refetch(); toast.success('Cuenta desvinculada'); } catch (e) { toast.error(errMsg(e)); } } }}>Desvincular</Button></motion.div>
            ))}
            {!linked.length && <p className="small muted">No tienes cuentas vinculadas.</p>}
            {available.length > 0 && <div className="row wrap mt-2">{available.map((a: any) => (
              <button key={a.id} type="button" className="sso-btn" style={{ padding: '0 14px' }} onClick={async () => { try { const r = await post('/me/identities/link-start', { providerId: a.id }); window.location.href = r.url; } catch (e) { toast.error(errMsg(e)); } }}><ProviderLogo type={a.type} />Vincular {a.displayName}</button>
            ))}</div>}
          </div>
        )}
      </Card>
      <Card title={<><Laptop size={16} /> Sesiones activas</>} actions={<Button size="sm" variant="danger-subtle" icon={<LogOut size={14} />} onClick={async () => { if (await confirm({ title: '¿Cerrar sesión en todos los dispositivos?', danger: true, confirmLabel: 'Cerrar todas' })) { await logout({ all: true }); nav('/login'); } }}>Cerrar todas</Button>}>
        {sessions.isLoading ? <SkeletonRows rows={2} /> : sessions.data?.items?.map((s: any) => (
          <div key={s.id} className="row" style={{ padding: '8px 0', borderBottom: '1px solid var(--c-border)' }}>
            {/Mobile|Android|iPhone/i.test(s.device) ? <Smartphone size={18} /> : <Monitor size={18} />}
            <div className="grow"><div className="small bold ellipsis" style={{ maxWidth: 480 }}>{s.device?.replace(/\(.*?\)/g, '').slice(0, 70) || 'Dispositivo'}</div><div className="xs muted">{s.ip} · activa {timeAgo(s.lastUsedAt)}</div></div>
            {s.current ? <Chip sm tone="ok">Esta sesión</Chip> : <Button size="sm" variant="subtle" icon={<Trash2 size={13} />} onClick={async () => { await del(`/auth/sessions/${s.id}`); sessions.refetch(); toast.success('Sesión cerrada'); }}>Cerrar</Button>}
          </div>
        ))}
      </Card>
    </div>
  );
}

function NotifTab() {
  const toast = useToast();
  const q = useQuery({ queryKey: ['notif-prefs'], queryFn: () => get('/notification-preferences') });
  const [p, setP] = useState<any>(null);
  useEffect(() => { if (q.data) setP(q.data); }, [q.data]);
  if (!p) return <SkeletonRows rows={6} />;
  const save = async (next: any) => { setP(next); try { await put('/notification-preferences', next); toast.success('Preferencias guardadas', { ms: 1800 }); } catch (e) { toast.error(errMsg(e)); } };
  return (
    <div className="col gap-4">
      <Card title="Avisos por tipo">
        <table className="table"><thead><tr><th>Evento</th><th style={{ textAlign: 'center' }}>En la app</th><th style={{ textAlign: 'center' }}>Correo</th></tr></thead>
          <tbody>{Object.entries(p.types).map(([k, label]: any) => (
            <tr key={k}><td className="small">{label}</td>
              <td style={{ textAlign: 'center' }}><Switch checked={p.prefs[k].inApp} onChange={(v) => save({ ...p, prefs: { ...p.prefs, [k]: { ...p.prefs[k], inApp: v } } })} /></td>
              <td style={{ textAlign: 'center' }}><Switch checked={p.prefs[k].email} onChange={(v) => save({ ...p, prefs: { ...p.prefs, [k]: { ...p.prefs[k], email: v } } })} /></td></tr>
          ))}</tbody></table>
      </Card>
      <Card title="Resumen diario por correo" sub="Vencidos, pendientes de hoy y alertas, en un solo correo.">
        <div className="row wrap gap-4"><Switch checked={p.dailyDigest} onChange={(v) => save({ ...p, dailyDigest: v })} label="Recibir resumen diario" />
          <Field label="Hora de envío">{(id) => <Select id={id} value={p.digestHour} disabled={!p.dailyDigest} onChange={(e) => save({ ...p, digestHour: +e.target.value })}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}</Select>}</Field></div>
      </Card>
    </div>
  );
}

/** Requisitos obligatorios tras el login: contraseña vencida o MFA obligatorio para administradores. */
export function ForcedRequirement() {
  const { requirement, clearRequirement, logout } = useAuth();
  return (
    <div className="auth-page" style={{ gridTemplateColumns: '1fr' }}>
      <div className="auth-panel">
        <motion.div className="auth-card" style={{ width: 'min(620px, 100%)' }} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }}>
          <div className="row mb-3"><ShieldCheck size={26} color="var(--c-accent)" /><h2 style={{ fontSize: 20 }}>{requirement === 'password' ? 'Tu contraseña venció' : 'Activa la verificación en dos pasos'}</h2></div>
          <p className="muted small mb-4">{requirement === 'password' ? 'Por política de seguridad debes definir una nueva contraseña para continuar.' : 'Tu organización exige MFA para administradores.'}</p>
          {requirement === 'password' ? <ChangePassword onDone={clearRequirement} /> : <MfaSetup onDone={clearRequirement} />}
          <button type="button" className="link small mt-4" onClick={() => logout()}>Cerrar sesión</button>
        </motion.div>
      </div>
    </div>
  );
}
