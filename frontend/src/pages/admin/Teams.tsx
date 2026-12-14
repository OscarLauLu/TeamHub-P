import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Crown, Plus, Users } from 'lucide-react';
import { useAuth, useDirectory } from '../../auth/AuthContext';
import { Avatar, Button, Card, Checkbox, Chip, Empty, Field, Input, Select, Skeleton, Switch, Textarea } from '../../ui/core';
import { Drawer, useToast } from '../../ui/overlay';
import { errMsg, get, patch, post, put } from '../../lib/api';

export default function AdminTeams() {
  const qc = useQueryClient(); const toast = useToast(); const { reload } = useAuth();
  const teams = useQuery({ queryKey: ['teams'], queryFn: () => get('/teams') });
  const dir = useDirectory();
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      if (edit.id) {
        await patch(`/teams/${edit.id}`, { name: edit.name, description: edit.description, active: edit.active });
        await put(`/teams/${edit.id}/members`, { leaderId: edit.leaderId || null, memberIds: edit.memberIds });
      } else await post('/teams', { name: edit.name, description: edit.description, leaderId: edit.leaderId || null, memberIds: edit.memberIds });
      toast.success(edit.id ? 'Equipo actualizado' : 'Equipo creado'); setEdit(null);
      qc.invalidateQueries({ queryKey: ['teams'] }); qc.invalidateQueries({ queryKey: ['directory'] }); setTimeout(() => reload(), 600);
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const users = dir.users.filter((u: any) => u.status !== 'INACTIVE');
  return (
    <div>
      <div className="toolbar"><span className="grow" /><Button variant="primary" icon={<Plus size={16} />} onClick={() => setEdit({ name: '', description: '', leaderId: '', memberIds: [], active: true })}>Nuevo equipo</Button></div>
      {teams.isLoading ? <div className="grid grid-3">{[1, 2, 3].map((i) => <Skeleton key={i} h={160} />)}</div> : !teams.data?.items?.length ? <Empty icon={<Users size={28} />} title="Aún no hay equipos" action={<Button variant="primary" onClick={() => setEdit({ name: '', description: '', leaderId: '', memberIds: [], active: true })}>Crear equipo</Button>}>Los equipos agrupan actividades, presupuestos y gastos compartidos.</Empty> : (
        <div className="grid grid-3">
          {teams.data.items.map((t: any) => (
            <Card key={t.id} onClick={() => setEdit({ ...t, memberIds: t.members.map((m: any) => m.id) })} title={t.name} sub={t.description} actions={!t.active && <Chip sm tone="neutral">Inactivo</Chip>}>
              <div className="row"><Crown size={14} color="var(--c-warning-ink)" /><span className="small">{t.leaderName || 'Sin líder'}</span></div>
              <div className="row mt-3"><div className="avatar-stack">{t.members.slice(0, 6).map((m: any) => <Avatar key={m.id} name={m.fullName} size="sm" />)}</div><span className="xs muted">{t.members.length} integrantes</span></div>
            </Card>
          ))}
        </div>
      )}
      <Drawer open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Editar equipo' : 'Nuevo equipo'} footer={<><Button variant="subtle" onClick={() => setEdit(null)}>Cancelar</Button><Button variant="primary" loading={busy} disabled={!edit?.name?.trim()} onClick={save}>Guardar</Button></>}>
        {edit && (
          <div className="col gap-4">
            <Field label="Nombre" required>{(id) => <Input id={id} autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
            <Field label="Descripción">{(id) => <Textarea id={id} rows={2} value={edit.description || ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />}</Field>
            <Field label="Líder" hint="Recibe el rol Líder automáticamente.">{(id) => <Select id={id} value={edit.leaderId || ''} onChange={(e) => setEdit({ ...edit, leaderId: e.target.value, memberIds: e.target.value && !edit.memberIds.includes(e.target.value) ? [...edit.memberIds, e.target.value] : edit.memberIds })}><option value="">Sin líder</option>{users.map((u: any) => <option key={u.id} value={u.id}>{u.fullName}</option>)}</Select>}</Field>
            {edit.id && <Switch checked={edit.active} onChange={(v) => setEdit({ ...edit, active: v })} label="Equipo activo" />}
            <Field label={`Integrantes (${edit.memberIds.length})`}>{() => (
              <div className="col gap-1" style={{ maxHeight: 340, overflow: 'auto' }}>
                <AnimatePresence>{users.map((u: any) => (
                  <motion.div key={u.id} layout className="row" style={{ padding: '4px 0' }}>
                    <Checkbox checked={edit.memberIds.includes(u.id)} disabled={u.id === edit.leaderId} onChange={(v) => setEdit({ ...edit, memberIds: v ? [...edit.memberIds, u.id] : edit.memberIds.filter((x: string) => x !== u.id) })} label={<span className="row"><Avatar name={u.fullName} url={u.avatarUrl} size="sm" />{u.fullName}{u.id === edit.leaderId && <Crown size={13} color="var(--c-warning-ink)" />}</span>} />
                  </motion.div>
                ))}</AnimatePresence>
              </div>
            )}</Field>
          </div>
        )}
      </Drawer>
    </div>
  );
}
