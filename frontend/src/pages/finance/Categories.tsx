import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Banknote, ChevronRight, CreditCard, GitMerge, Landmark, Lock, MoreVertical, Pencil, Plus, Repeat, Smartphone, Trash2, Wallet } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { Button, Card, Chip, Field, Input, Segmented, Select, SkeletonRows, Switch } from '../../ui/core';
import { Menu, Modal, useConfirm, useToast } from '../../ui/overlay';
import { useFinanceScope } from '../../ui/pickers';
import { CATEGORY_ICONS, CatIcon } from '../../lib/icons';
import { del, errMsg, get, patch, post, put } from '../../lib/api';
import { dmy, money, todayISO } from '../../lib/format';

const ACC_ICON: Record<string, any> = { CASH: Banknote, BANK: Landmark, CREDIT_CARD: CreditCard, WALLET: Smartphone };
const ACC_LABEL: Record<string, string> = { CASH: 'Efectivo', BANK: 'Cuenta bancaria', CREDIT_CARD: 'Tarjeta de crédito', WALLET: 'Billetera digital' };
const COLORS = ['#E67E22', '#2980B9', '#8E44AD', '#16A085', '#7F8C8D', '#C0392B', '#2C3E50', '#D35400', '#34495E', '#7D3C98', '#2E7D32', '#00897B'];

export default function Categories() {
  const { isAdmin, can } = useAuth();
  const toast = useToast(); const confirm = useConfirm(); const qc = useQueryClient();
  const { scope, teamId, params } = useFinanceScope();
  const [kind, setKind] = useState<'EXPENSE' | 'INCOME'>('EXPENSE');
  const cats = useQuery({ queryKey: ['categories', 'all', kind], queryFn: () => get('/categories', { kind, includeInactive: 'true' }) });
  const accounts = useQuery({ queryKey: ['accounts', 'all'], queryFn: () => get('/accounts', { includeInactive: 'true' }) });
  const recurring = useQuery({ queryKey: ['recurring', params], queryFn: () => get('/recurring-templates', params) });
  const [edit, setEdit] = useState<any>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [merge, setMerge] = useState<any>(null);
  const [accOpen, setAccOpen] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['categories'] }); qc.invalidateQueries({ queryKey: ['accounts'] }); qc.invalidateQueries({ queryKey: ['recurring'] }); };
  const items = cats.data?.items || [];
  const parents = items.filter((c: any) => !c.parentId);
  const canTeam = isAdmin || can('finance:category:manage');
  const editable = (c: any) => (c.ownerScope === 'PERSONAL') || (c.ownerScope === 'TEAM' && canTeam) || isAdmin;

  const saveCat = async () => {
    try {
      if (edit.id) await patch(`/categories/${edit.id}`, { name: edit.name, color: edit.color, icon: edit.icon });
      else await post('/categories', { kind, name: edit.name, color: edit.color, icon: edit.icon, parentId: edit.parentId || undefined, ownerScope: edit.ownerScope, teamId: edit.ownerScope === 'TEAM' ? teamId : undefined });
      toast.success(edit.id ? 'Categoría actualizada' : 'Categoría creada'); setEdit(null); refresh();
    } catch (e) { toast.error(errMsg(e)); }
  };
  const remove = async (c: any) => {
    if (!(await confirm({ title: `¿Eliminar “${c.name}”?`, body: 'Si tiene movimientos, se desactivará en lugar de eliminarse (RN-11).', danger: true, confirmLabel: 'Continuar' }))) return;
    try { const r = await del(`/categories/${c.id}`); toast.success(r?.deactivated ? 'Categoría desactivada' : 'Categoría eliminada'); refresh(); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0,1.3fr) minmax(0,1fr)' }}>
      <Card title="Categorías" actions={<>
        <Segmented id="cat-kind" value={kind} onChange={setKind} options={[{ value: 'EXPENSE', label: 'Gastos' }, { value: 'INCOME', label: 'Ingresos' }]} />
        {(isAdmin || (scope === 'TEAM' && canTeam)) && <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setEdit({ name: '', color: COLORS[0], icon: 'other', ownerScope: isAdmin && scope === 'PERSONAL' ? 'GLOBAL' : 'TEAM' })}>Categoría</Button>}
      </>}>
        <p className="xs muted mb-3">Las categorías del sistema son comunes a todos. Puedes crear subcategorías personales; el responsable financiero crea categorías del equipo.</p>
        {cats.isLoading ? <SkeletonRows rows={8} /> : parents.map((p: any) => {
          const subs = items.filter((c: any) => c.parentId === p.id);
          const open = expanded[p.id];
          return (
            <div key={p.id} style={{ borderBottom: '1px solid var(--c-border)' }}>
              <div className="row" style={{ padding: '8px 4px', opacity: p.active ? 1 : 0.5 }}>
                <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-expanded={!!open} aria-label="Expandir" onClick={() => setExpanded({ ...expanded, [p.id]: !open })}><ChevronRight size={15} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform .2s' }} /></button>
                <span className="cat-badge"><span className="cat-ico" style={{ background: p.color }}><CatIcon name={p.icon} size={14} /></span><b>{p.name}</b></span>
                {p.isSystem && <Chip sm tone="neutral"><Lock size={10} /> Sistema</Chip>}{p.ownerScope === 'TEAM' && <Chip sm tone="info">Equipo</Chip>}{!p.active && <Chip sm tone="warn">Inactiva</Chip>}
                <span className="grow" /><span className="xs muted">{subs.length} sub</span>
                <Button size="sm" variant="subtle" icon={<Plus size={13} />} onClick={() => { setExpanded({ ...expanded, [p.id]: true }); setEdit({ name: '', color: p.color, icon: p.icon, parentId: p.id, ownerScope: scope === 'TEAM' && canTeam ? 'TEAM' : 'PERSONAL' }); }}>Sub</Button>
                {editable(p) && <Menu trigger={({ toggle }) => <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Acciones" onClick={toggle}><MoreVertical size={15} /></button>} items={[
                  { label: 'Editar', icon: <Pencil size={14} />, onClick: () => setEdit(p) },
                  { label: 'Fusionar con…', icon: <GitMerge size={14} />, onClick: () => setMerge(p) },
                  { label: p.active ? 'Desactivar / eliminar' : 'Reactivar', icon: <Trash2 size={14} />, danger: p.active, onClick: () => (p.active ? remove(p) : patch(`/categories/${p.id}`, { active: true }).then(refresh)) },
                ]} />}
              </div>
              <AnimatePresence initial={false}>
                {open && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} style={{ overflow: 'hidden', paddingLeft: 40 }}>
                    {subs.length === 0 && <div className="xs faint" style={{ padding: '4px 0 10px' }}>Sin subcategorías.</div>}
                    {subs.map((s: any) => (
                      <div key={s.id} className="row" style={{ padding: '5px 0', opacity: s.active ? 1 : 0.5 }}>
                        <span className="dot" style={{ background: s.color }} /><span className="small grow">{s.name}</span>
                        {s.ownerScope === 'PERSONAL' && <Chip sm tone="outline">Personal</Chip>}{s.ownerScope === 'TEAM' && <Chip sm tone="info">Equipo</Chip>}
                        {s.usage > 0 && <span className="xs faint">{s.usage} usos</span>}
                        {editable(s) && <>
                          <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Editar" onClick={() => setEdit(s)}><Pencil size={13} /></button>
                          <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Fusionar" onClick={() => setMerge(s)}><GitMerge size={13} /></button>
                          <button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Eliminar" onClick={() => remove(s)}><Trash2 size={13} /></button>
                        </>}
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </Card>

      <div className="col gap-4">
        <Card title={<><Wallet size={16} /> Cuentas y medios de pago</>} actions={<Button size="sm" icon={<Plus size={14} />} onClick={() => setAccOpen(true)}>Cuenta</Button>}>
          {accounts.isLoading ? <SkeletonRows rows={3} /> : (accounts.data?.items || []).filter((a: any) => a.ownerScope === scope && (scope === 'PERSONAL' || a.ownerId === teamId)).map((a: any, i: number) => {
            const I = ACC_ICON[a.type] || Wallet;
            return (
              <motion.div key={a.id} className="row" style={{ padding: '8px 0', borderBottom: '1px solid var(--c-border)', opacity: a.active ? 1 : 0.5 }} initial={{ opacity: 0, x: -6 }} animate={{ opacity: a.active ? 1 : 0.5, x: 0 }} transition={{ delay: i * 0.04 }}>
                <span className="notif-icon"><I size={17} /></span>
                <div className="grow"><b className="small">{a.name}</b><div className="xs muted">{ACC_LABEL[a.type]} · {a.currency}</div></div>
                <b className="num" style={{ color: a.balance < 0 ? 'var(--c-danger)' : undefined }}>{money(a.balance, a.currency)}</b>
                <Switch checked={a.active} onChange={async (v) => { await patch(`/accounts/${a.id}`, { active: v }); refresh(); }} />
              </motion.div>
            );
          })}
        </Card>
        <Card title={<><Repeat size={16} /> Ingresos y gastos recurrentes</>}>
          {recurring.isLoading ? <SkeletonRows rows={3} /> : !recurring.data?.items?.length ? <p className="small muted">Activa “Repetir cada mes” al registrar un gasto (alquiler, suscripciones) y aparecerá aquí.</p> : recurring.data.items.map((r: any) => (
            <div key={r.id} className="row" style={{ padding: '8px 0', borderBottom: '1px solid var(--c-border)' }}>
              <span className="dot" style={{ background: r.categoryColor }} />
              <div className="grow"><b className="small">{r.template.vendor || r.template.description || r.categoryName}</b><div className="xs muted">{r.txType === 'EXPENSE' ? 'Gasto' : 'Ingreso'} mensual · próximo {dmy(r.nextRunOn)}</div></div>
              <b className="num small">{money(r.template.amount, r.template.currency)}</b>
              <Switch checked={r.active} onChange={async (v) => { await patch(`/recurring-templates/${r.id}`, { active: v }); refresh(); toast.info(v ? 'Recurrencia activada' : 'Recurrencia pausada'); }} />
              <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Eliminar" onClick={async () => { if (await confirm({ title: '¿Eliminar esta recurrencia?', body: 'Los movimientos ya creados se mantienen.', danger: true, confirmLabel: 'Eliminar' })) { await del(`/recurring-templates/${r.id}`); refresh(); } }}><Trash2 size={13} /></button>
            </div>
          ))}
        </Card>
        {(isAdmin || can('finance:team:write')) && <ExchangeRateCard />}
      </div>

      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Editar categoría' : edit?.parentId ? 'Nueva subcategoría' : 'Nueva categoría'} footer={<><Button variant="subtle" onClick={() => setEdit(null)}>Cancelar</Button><Button variant="primary" disabled={!edit?.name?.trim()} onClick={saveCat}>Guardar</Button></>}>
        {edit && (
          <div className="col gap-4">
            <Field label="Nombre" required>{(id) => <Input id={id} autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={50} />}</Field>
            {!edit.id && !edit.parentId && isAdmin && <Field label="Alcance">{(id) => <Select id={id} value={edit.ownerScope} onChange={(e) => setEdit({ ...edit, ownerScope: e.target.value })}><option value="GLOBAL">Global (todos)</option>{teamId && <option value="TEAM">Solo el equipo</option>}</Select>}</Field>}
            {!edit.id && edit.parentId && canTeam && scope === 'TEAM' && <Field label="Alcance">{(id) => <Select id={id} value={edit.ownerScope} onChange={(e) => setEdit({ ...edit, ownerScope: e.target.value })}><option value="PERSONAL">Personal</option><option value="TEAM">Equipo</option></Select>}</Field>}
            <Field label="Color">{() => <div className="row wrap">{COLORS.map((c) => <motion.button key={c} type="button" whileTap={{ scale: 0.85 }} aria-label={c} onClick={() => setEdit({ ...edit, color: c })} style={{ width: 28, height: 28, borderRadius: '50%', background: c, border: edit.color === c ? '3px solid var(--c-text)' : '3px solid transparent', cursor: 'pointer' }} />)}</div>}</Field>
            {!edit.parentId && <Field label="Ícono">{() => <div className="row wrap">{Object.keys(CATEGORY_ICONS).map((k) => <button key={k} type="button" onClick={() => setEdit({ ...edit, icon: k })} className="cat-tile" style={{ ['--cat' as any]: edit.color, minHeight: 0, padding: 6, width: 44 }} aria-pressed={edit.icon === k} aria-label={k}><span className="cat-ico" style={{ background: edit.icon === k ? edit.color : 'var(--c-text-faint)' }}><CatIcon name={k} size={14} /></span></button>)}</div>}</Field>}
          </div>
        )}
      </Modal>
      <MergeModal cat={merge} cats={items} onClose={(ok) => { setMerge(null); if (ok) refresh(); }} />
      <AccountModal open={accOpen} onClose={(ok) => { setAccOpen(false); if (ok) refresh(); }} />
    </div>
  );
}

function MergeModal({ cat, cats, onClose }: { cat: any; cats: any[]; onClose: (ok?: boolean) => void }) {
  const toast = useToast(); const [target, setTarget] = useState('');
  return (
    <Modal open={!!cat} onClose={() => onClose()} title={`Fusionar “${cat?.name}”`} footer={<><Button variant="subtle" onClick={() => onClose()}>Cancelar</Button><Button variant="danger" disabled={!target} onClick={async () => { try { const r = await post(`/categories/${cat.id}/merge`, { targetId: target }); toast.success(`${r.moved} movimientos reasignados`); onClose(true); } catch (e) { toast.error(errMsg(e)); } }}>Fusionar</Button></>}>
      <p className="small muted mb-3">Los movimientos y presupuestos de “{cat?.name}” pasarán a la categoría destino y esta quedará desactivada.</p>
      <Select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Destino"><option value="">Categoría destino…</option>{cats.filter((c) => c.id !== cat?.id && c.active).map((c) => <option key={c.id} value={c.id}>{c.parentName ? `${c.parentName} › ${c.name}` : c.name}</option>)}</Select>
    </Modal>
  );
}

function AccountModal({ open, onClose }: { open: boolean; onClose: (ok?: boolean) => void }) {
  const toast = useToast(); const { params } = useFinanceScope();
  const [f, setF] = useState({ name: '', type: 'BANK', currency: 'PEN', openingBalance: '' });
  return (
    <Modal open={open} onClose={() => onClose()} title="Nueva cuenta" footer={<><Button variant="subtle" onClick={() => onClose()}>Cancelar</Button><Button variant="primary" disabled={!f.name.trim()} onClick={async () => { try { await post('/accounts', { ...params, ...f, openingBalance: +f.openingBalance || 0 }); toast.success('Cuenta creada'); setF({ name: '', type: 'BANK', currency: 'PEN', openingBalance: '' }); onClose(true); } catch (e) { toast.error(errMsg(e)); } }}>Crear</Button></>}>
      <div className="grid grid-2">
        <Field label="Nombre" required className="span-2">{(id) => <Input id={id} autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Ej. BCP sueldo, Visa, Yape" />}</Field>
        <Field label="Tipo">{(id) => <Select id={id} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{Object.entries(ACC_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
        <Field label="Moneda">{(id) => <Select id={id} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}><option>PEN</option><option>USD</option></Select>}</Field>
        <Field label="Saldo inicial" className="span-2">{(id) => <Input id={id} inputMode="decimal" value={f.openingBalance} onChange={(e) => setF({ ...f, openingBalance: e.target.value })} placeholder="0.00" />}</Field>
      </div>
    </Modal>
  );
}

function ExchangeRateCard() {
  const toast = useToast();
  const [date, setDate] = useState(todayISO()); const [rate, setRate] = useState('');
  const cur = useQuery({ queryKey: ['fx', date], queryFn: () => get('/exchange-rates', { date }).catch(() => null) });
  return (
    <Card title="Tipo de cambio USD → PEN" sub={cur.data ? `Vigente: ${cur.data.rate} (${dmy(cur.data.date)})` : 'Sin tipo de cambio registrado para la fecha'}>
      <div className="row wrap"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Fecha" /><Input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="3.7500" aria-label="Tipo de cambio" style={{ width: 110 }} />
        <Button variant="primary" size="sm" disabled={!(+rate > 0)} onClick={async () => { try { await put('/exchange-rates', { date, rate: +rate }); toast.success('Tipo de cambio registrado'); setRate(''); cur.refetch(); } catch (e) { toast.error(errMsg(e)); } }}>Guardar</Button></div>
    </Card>
  );
}
