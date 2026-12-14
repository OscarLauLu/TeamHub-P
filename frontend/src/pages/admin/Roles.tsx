import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Lock, Plus, Save, Trash2 } from 'lucide-react';
import { Button, Card, Checkbox, Chip, Field, Input, SkeletonRows } from '../../ui/core';
import { Modal, useConfirm, useToast } from '../../ui/overlay';
import { del, errMsg, get, post, put } from '../../lib/api';

/** Matriz de roles × permisos editable (UC-10). */
export default function AdminRoles() {
  const qc = useQueryClient(); const toast = useToast(); const confirm = useConfirm();
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get('/roles') });
  const perms = useQuery({ queryKey: ['permissions'], queryFn: () => get('/permissions') });
  const [matrix, setMatrix] = useState<Record<string, string[]>>({});
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [newRole, setNewRole] = useState<any>(null);
  useEffect(() => { if (roles.data) { setMatrix(Object.fromEntries(roles.data.items.map((r: any) => [r.code, r.permissions]))); setDirty(new Set()); } }, [roles.data]);
  const modules = useMemo(() => { const m: Record<string, any[]> = {}; for (const p of perms.data?.items || []) (m[p.module] ||= []).push(p); return m; }, [perms.data]);
  const toggle = (role: string, p: string, v: boolean) => { setMatrix((m) => ({ ...m, [role]: v ? [...m[role], p] : m[role].filter((x) => x !== p) })); setDirty((d) => new Set(d).add(role)); };
  const save = async () => {
    setSaving(true);
    try { for (const r of dirty) await put(`/roles/${r}/permissions`, { permissions: matrix[r] }); toast.success('Permisos actualizados', { body: 'Se aplican en el próximo inicio de sesión o renovación de sesión (≤ 15 min).' }); qc.invalidateQueries({ queryKey: ['roles'] }); }
    catch (e) { toast.error(errMsg(e)); } finally { setSaving(false); }
  };
  if (roles.isLoading || perms.isLoading) return <SkeletonRows rows={10} />;
  const list = roles.data.items;
  return (
    <div>
      <div className="toolbar"><span className="muted small">Marca los permisos de cada rol. “Propio / Equipo” se aplica automáticamente según la pertenencia (sección 1.2).</span><span className="grow" />
        <Button icon={<Plus size={15} />} onClick={() => setNewRole({ code: '', name: '' })}>Nuevo rol</Button>
        <Button variant="primary" icon={<Save size={15} />} loading={saving} disabled={!dirty.size} onClick={save}>Guardar cambios{dirty.size ? ` (${dirty.size})` : ''}</Button></div>
      <Card className="pad-0">
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Permiso</th>{list.map((r: any) => (
              <th key={r.code} style={{ textAlign: 'center', minWidth: 110 }}>
                <div>{r.name}</div><div className="row" style={{ justifyContent: 'center', gap: 4, marginTop: 4 }}>{r.isSystem ? <Chip sm tone="neutral"><Lock size={10} /> Sistema</Chip> : <button type="button" className="icon-btn" style={{ width: 22, height: 22 }} aria-label="Eliminar rol" onClick={async () => { if (await confirm({ title: `¿Eliminar el rol ${r.name}?`, danger: true, confirmLabel: 'Eliminar' })) { try { await del(`/roles/${r.code}`); qc.invalidateQueries({ queryKey: ['roles'] }); } catch (e) { toast.error(errMsg(e)); } } }}><Trash2 size={12} /></button>}<span className="xs faint">{r.userCount} usu.</span></div>
              </th>
            ))}</tr></thead>
            <tbody>
              {Object.entries(modules).map(([mod, ps]) => (
                <React.Fragment key={mod}>
                  <tr><td colSpan={list.length + 1} style={{ background: 'var(--c-surface-2)', fontWeight: 700, fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em' }}>{mod}</td></tr>
                  {ps.map((p: any) => (
                    <tr key={p.code}>
                      <td><div className="small bold">{p.label}</div><div className="xs faint">{p.code}</div></td>
                      {list.map((r: any) => <td key={r.code} style={{ textAlign: 'center' }}><motion.span style={{ display: 'inline-flex' }} whileTap={{ scale: 0.85 }}><Checkbox checked={matrix[r.code]?.includes(p.code)} disabled={r.code === 'ADMIN'} onChange={(v) => toggle(r.code, p.code, v)} ariaLabel={`${r.name}: ${p.label}`} /></motion.span></td>)}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Modal open={!!newRole} onClose={() => setNewRole(null)} title="Nuevo rol" footer={<><Button variant="subtle" onClick={() => setNewRole(null)}>Cancelar</Button><Button variant="primary" disabled={!newRole?.code || !newRole?.name} onClick={async () => { try { await post('/roles', { ...newRole, permissions: [] }); toast.success('Rol creado'); setNewRole(null); qc.invalidateQueries({ queryKey: ['roles'] }); } catch (e) { toast.error(errMsg(e)); } }}>Crear</Button></>}>
        {newRole && <div className="grid grid-2"><Field label="Código" required>{(id) => <Input id={id} autoFocus value={newRole.code} onChange={(e) => setNewRole({ ...newRole, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} placeholder="SUPERVISOR" />}</Field><Field label="Nombre" required>{(id) => <Input id={id} value={newRole.name} onChange={(e) => setNewRole({ ...newRole, name: e.target.value })} />}</Field></div>}
      </Modal>
    </div>
  );
}
