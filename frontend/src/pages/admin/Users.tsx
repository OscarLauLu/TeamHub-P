import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Mail, MoreVertical, Search, UserCheck, UserPlus, UserX } from 'lucide-react';
import { useAuth, useDirectory } from '../../auth/AuthContext';
import { Avatar, Button, Checkbox, Chip, Field, Input, Select, SkeletonRows } from '../../ui/core';
import { Drawer, Menu, useConfirm, useToast } from '../../ui/overlay';
import { errMsg, get, patch, post } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { timeAgo } from '../../lib/format';

const STATUS: Record<string, { label: string; tone: string }> = { ACTIVE: { label: 'Activo', tone: 'ok' }, INVITED: { label: 'Invitado', tone: 'info' }, INACTIVE: { label: 'Inactivo', tone: 'neutral' } };

export default function AdminUsers() {
  const qc = useQueryClient(); const toast = useToast(); const confirm = useConfirm(); const nav = useNavigate();
  const { claims } = useAuth();
  const [q, setQ] = useState(''); const [status, setStatus] = useState('');
  const dq = useDebounced(q, 250);
  const users = useQuery({ queryKey: ['admin-users', dq, status], queryFn: () => get('/users', { q: dq, status }) });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get('/roles') });
  const dir = useDirectory();
  const [edit, setEdit] = useState<any>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['admin-users'] }); qc.invalidateQueries({ queryKey: ['directory'] }); };
  const setStatusOf = async (u: any, s: string) => {
    if (s === 'INACTIVE' && !(await confirm({ title: `¿Desactivar a ${u.fullName}?`, body: 'Se cerrarán sus sesiones. Sus actividades abiertas quedarán listadas para reasignación y se avisará a los líderes.', danger: true, confirmLabel: 'Desactivar' }))) return;
    try {
      await patch(`/users/${u.id}`, { status: s });
      toast.success(s === 'INACTIVE' ? `${u.fullName} fue desactivado` : `${u.fullName} fue reactivado`, s === 'INACTIVE' ? { action: { label: 'Ver sus actividades', onClick: () => nav(`/productividad/actividades?ownerId=${u.id}`) } } : {});
      refresh();
    } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div>
      <div className="toolbar">
        <div className="input-group" style={{ minWidth: 240 }}><span className="input-icon"><Search size={15} /></span><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar nombre o correo" style={{ height: 34 }} aria-label="Buscar usuarios" /></div>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Estado"><option value="">Estado: todos</option><option value="ACTIVE">Activos</option><option value="INVITED">Invitados</option><option value="INACTIVE">Inactivos</option></Select>
        <span className="grow" />
        <Button variant="primary" icon={<UserPlus size={16} />} onClick={() => setEdit({ email: '', fullName: '', jobTitle: '', roles: ['MEMBER'], teamIds: [] })}>Invitar usuario</Button>
      </div>
      <div className="card pad-0">
        {users.isLoading ? <div style={{ padding: 16 }}><SkeletonRows rows={6} /></div> : (
          <div className="table-wrap"><table className="table responsive">
            <thead><tr><th>Usuario</th><th>Roles</th><th>Equipos</th><th>Estado</th><th>Último ingreso</th><th /></tr></thead>
            <tbody>
              <AnimatePresence initial={false}>{users.data?.items?.map((u: any, i: number) => (
                <motion.tr key={u.id} className="clickable" onClick={() => setEdit({ ...u, teamIds: u.teams.map((t: any) => t.id) })} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 15) * 0.015 }}>
                  <td data-label="Usuario"><span className="row"><Avatar name={u.fullName} url={u.avatarUrl} /><span><b className="small">{u.fullName}</b><div className="xs muted">{u.email}{u.jobTitle && ` · ${u.jobTitle}`}</div></span></span></td>
                  <td data-label="Roles"><div className="row wrap" style={{ gap: 4 }}>{u.roles.map((r: string) => <Chip key={r} sm tone={r === 'ADMIN' ? 'bad' : 'info'}>{roles.data?.items?.find((x: any) => x.code === r)?.name || r}</Chip>)}</div></td>
                  <td data-label="Equipos" className="small">{u.teams.map((t: any) => t.name).join(', ') || <span className="faint">—</span>}</td>
                  <td data-label="Estado"><Chip sm tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Chip></td>
                  <td data-label="Último ingreso" className="small muted">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Nunca'}</td>
                  <td onClick={(e) => e.stopPropagation()}>
                    <Menu trigger={({ toggle }) => <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Acciones" onClick={toggle}><MoreVertical size={16} /></button>} items={[
                      ...(u.status === 'INVITED' ? [{ label: 'Reenviar invitación', icon: <Mail size={15} />, onClick: async () => { try { await post(`/users/${u.id}/resend-invite`); toast.success('Invitación reenviada'); } catch (e) { toast.error(errMsg(e)); } } }] : []),
                      u.status === 'INACTIVE' ? { label: 'Reactivar', icon: <UserCheck size={15} />, onClick: () => setStatusOf(u, 'ACTIVE') } : { label: 'Desactivar', icon: <UserX size={15} />, danger: true, disabled: u.id === claims?.sub, onClick: () => setStatusOf(u, 'INACTIVE') },
                    ]} />
                  </td>
                </motion.tr>
              ))}</AnimatePresence>
            </tbody>
          </table></div>
        )}
      </div>
      <UserDrawer u={edit} roles={roles.data?.items || []} teams={dir.teams} onClose={(ok) => { setEdit(null); if (ok) refresh(); }} />
    </div>
  );
}

function UserDrawer({ u, roles, teams, onClose }: { u: any; roles: any[]; teams: any[]; onClose: (ok?: boolean) => void }) {
  const toast = useToast();
  const [f, setF] = useState<any>(null);
  const [err, setErr] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (u) { setF({ ...u }); setErr({}); } }, [u]);
  const save = async () => {
    const e: Record<string, string> = {};
    if (!f.id && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) e.email = 'Correo inválido.';
    if (!f.fullName?.trim()) e.fullName = 'Nombre obligatorio.';
    if (!f.roles.length) e.roles = 'Asigna al menos un rol.';
    setErr(e); if (Object.keys(e).length) return;
    setBusy(true);
    try {
      if (f.id) await patch(`/users/${f.id}`, { fullName: f.fullName, jobTitle: f.jobTitle, roles: f.roles, teamIds: f.teamIds });
      else await post('/users', { email: f.email, fullName: f.fullName, jobTitle: f.jobTitle, roles: f.roles, teamIds: f.teamIds });
      toast.success(f.id ? 'Usuario actualizado' : 'Invitación enviada', { body: f.id ? undefined : `${f.email} recibirá un enlace válido por 7 días.` });
      setF(null); onClose(true);
    } catch (x) { toast.error(errMsg(x)); } finally { setBusy(false); }
  };
  return (
    <Drawer open={!!u} onClose={() => { setF(null); onClose(); }} title={u?.id ? 'Editar usuario' : 'Invitar usuario'} footer={<><Button variant="subtle" onClick={() => { setF(null); onClose(); }}>Cancelar</Button><Button variant="primary" loading={busy} onClick={save}>{u?.id ? 'Guardar' : 'Enviar invitación'}</Button></>}>
      {f && (
        <div className="col gap-4">
          <Field label="Correo" required error={err.email}>{(id) => <Input id={id} type="email" value={f.email} disabled={!!f.id} onChange={(e) => setF({ ...f, email: e.target.value })} invalid={!!err.email} autoFocus={!f.id} />}</Field>
          <Field label="Nombre completo" required error={err.fullName}>{(id) => <Input id={id} value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} invalid={!!err.fullName} />}</Field>
          <Field label="Cargo">{(id) => <Input id={id} value={f.jobTitle || ''} onChange={(e) => setF({ ...f, jobTitle: e.target.value })} />}</Field>
          <Field label="Roles" required error={err.roles}>{() => (
            <div className="col gap-2">{roles.map((r) => <Checkbox key={r.code} checked={f.roles.includes(r.code)} onChange={(v) => setF({ ...f, roles: v ? [...f.roles, r.code] : f.roles.filter((x: string) => x !== r.code) })} label={<span><b className="small">{r.name}</b> <span className="xs muted">{r.permissions.length} permisos</span></span>} />)}</div>
          )}</Field>
          <Field label="Equipos">{() => (
            <div className="col gap-2">{teams.length ? teams.map((t: any) => <Checkbox key={t.id} checked={f.teamIds.includes(t.id)} onChange={(v) => setF({ ...f, teamIds: v ? [...f.teamIds, t.id] : f.teamIds.filter((x: string) => x !== t.id) })} label={t.name} />) : <span className="small muted">Aún no hay equipos.</span>}</div>
          )}</Field>
        </div>
      )}
    </Drawer>
  );
}
