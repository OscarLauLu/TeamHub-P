import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, Reorder, motion } from 'framer-motion';
import { Bell, CalendarDays, ChevronDown, GripVertical, ListTodo, Plus, Repeat, Sparkles, Trash2, CornerDownLeft } from 'lucide-react';
import { Button, Checkbox, Empty, Field, Input, PriorityChip, Progress, Select, SkeletonRows, Textarea, cx } from '../../ui/core';
import { Drawer, useConfirm, useToast } from '../../ui/overlay';
import { del, errMsg, get, patch, post, put } from '../../lib/api';
import { PRIORITY_LABEL, dateTime, relDay, toLocalISO } from '../../lib/format';

// ---------- Entrada rápida con atajos (UC-23) ----------
export function QuickAdd({ onCreated, activityId }: { onCreated?: () => void; activityId?: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const hints = useMemo(() => {
    const h: string[] = [];
    if (/\b(hoy|mañana|pasado mañana|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|\d{1,2}\/\d{1,2})\b/i.test(text)) h.push('fecha');
    if (/\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\b\d{1,2}:\d{2}\b/i.test(text)) h.push('hora');
    if (/!(alta|cr[ií]tica|media|baja)/i.test(text)) h.push('prioridad');
    if (/#\S+/.test(text)) h.push('#proyecto');
    return h;
  }, [text]);
  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const t = await post('/tasks/quick', { text, activityId });
      setText('');
      toast.success('Pendiente creado', { body: `${t.title}${t.dueAt ? ` · ${relDay(toLocalISO(t.dueAt))}` : ''}` });
      onCreated?.();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div>
      <div className="quick-add">
        <Plus size={18} color="var(--c-accent)" />
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} placeholder='Agregar pendiente… prueba "Enviar informe viernes 5pm !alta"' aria-label="Agregar pendiente" disabled={busy} />
        <AnimatePresence>{hints.map((h) => <motion.span key={h} className="chip info sm desktop-only" initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }}>{h}</motion.span>)}</AnimatePresence>
        <Button size="sm" variant={text ? 'primary' : 'subtle'} onClick={submit} loading={busy} disabled={!text.trim()} icon={<CornerDownLeft size={14} />}>Agregar</Button>
      </div>
    </div>
  );
}

// ---------- Elemento de "Mi día" (pendiente, ocurrencia o actividad) ----------
export function MyDayItem({ item, onChanged, overdue }: { item: any; onChanged: () => void; overdue?: boolean }) {
  const toast = useToast();
  const nav = useNavigate();
  const [done, setDone] = useState(item.status === 'DONE');
  const toggle = async (v: boolean) => {
    setDone(v);
    try {
      if (item.kind === 'task') await patch(`/tasks/${item.id}`, { status: v ? 'DONE' : 'TODO' });
      else if (item.kind === 'occurrence') await post(`/occurrences/${item.id}/transitions`, { to: v ? 'DONE' : 'IN_PROGRESS' });
      else await post(`/activities/${item.id}/transitions`, { to: v ? 'DONE' : 'IN_PROGRESS' });
      if (v) toast.success('¡Completado!', { body: item.title, action: { label: 'Deshacer', onClick: () => toggle(false) } });
      setTimeout(onChanged, 400);
    } catch (e) { setDone(!v); toast.error(errMsg(e)); }
  };
  return (
    <motion.div layout className={cx('task-row', done && 'done')} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 30 }}>
      <Checkbox checked={done} onChange={toggle} round ariaLabel={`Completar ${item.title}`} />
      <div className="grow" style={{ minWidth: 0, cursor: item.kind !== 'task' ? 'pointer' : undefined }} onClick={() => item.kind !== 'task' && nav(`/productividad/actividades?id=${item.activityId}`)}>
        <div className="task-title ellipsis">{item.code && <span className="faint xs">{item.code} · </span>}{item.title}</div>
        <div className="xs muted row">{item.kind === 'occurrence' && <><Repeat size={11} /> Recurrente ·</>}<span className={overdue ? 'danger-text bold' : ''}>{relDay(item.date)}</span>{item.hasTime && item.dueAt && <span>· {new Date(item.dueAt).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Lima' })}</span>}</div>
      </div>
      <PriorityChip priority={item.priority} sm />
    </motion.div>
  );
}

// ---------- Página Pendientes / Mi día (E05) ----------
export default function Tasks() {
  const qc = useQueryClient();
  const toast = useToast();
  const day = useQuery({ queryKey: ['my-day'], queryFn: () => get('/my-day') });
  const tasks = useQuery({ queryKey: ['tasks'], queryFn: () => get('/tasks', { status: 'TODO' }) });
  const [open, setOpen] = useState<any>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [view, setView] = useState<'day' | 'list'>('day');
  const refresh = () => { qc.invalidateQueries({ queryKey: ['my-day'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); };
  const g = day.data?.groups;
  const groups = g ? [
    { key: 'overdue', label: 'Vencidos', items: g.overdue, danger: true },
    { key: 'today', label: 'Hoy', items: g.today },
    { key: 'upcoming', label: 'Próximos 7 días', items: g.upcoming },
    { key: 'noDate', label: 'Sin fecha', items: g.noDate },
  ] : [];
  const [order, setOrder] = useState<any[] | null>(null);
  const list = order || tasks.data?.items || [];
  const saveOrder = async () => { if (!order) return; try { await put('/tasks/order', { ids: order.map((t) => t.id) }); refresh(); } catch (e) { toast.error(errMsg(e)); } setOrder(null); };

  return (
    <div className="col gap-4">
      <div className="row between wrap">
        <div className="segmented" role="group">
          {[['day', 'Mi día'], ['list', 'Todos mis pendientes']].map(([k, l]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k as any)}>{view === k && <motion.span layoutId="seg-tasks" className="seg-pill" />}{l}</button>
          ))}
        </div>
        {day.data && <span className="chip ok"><Sparkles size={12} /> {day.data.completedToday} completados hoy</span>}
      </div>
      <QuickAdd onCreated={refresh} />
      {view === 'day' ? (
        day.isLoading ? <SkeletonRows rows={6} /> : groups.every((x) => !x.items.length) ? (
          <Empty icon={<ListTodo size={28} />} title="No tienes pendientes">Escribe arriba tu primer pendiente. Usa atajos como “mañana”, “viernes 5pm”, “!alta” o “#proyecto”.</Empty>
        ) : groups.filter((x) => x.items.length).map((grp) => (
          <section key={grp.key}>
            <div className={cx('group-title', grp.danger && 'danger', collapsed[grp.key] && 'collapsed')} onClick={() => setCollapsed((c) => ({ ...c, [grp.key]: !c[grp.key] }))} role="button" tabIndex={0} aria-expanded={!collapsed[grp.key]}>
              <ChevronDown size={16} className="chev" />{grp.label}<span className="chip neutral sm">{grp.items.length}</span>
            </div>
            <AnimatePresence initial={false}>
              {!collapsed[grp.key] && (
                <motion.div className="col" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25 }} style={{ overflow: 'hidden' }}>
                  <AnimatePresence>{grp.items.map((it: any) => (
                    <div key={`${it.kind}-${it.id}`} onDoubleClick={() => it.kind === 'task' && setOpen(it)}>
                      <MyDayItem item={it} onChanged={refresh} overdue={grp.danger} />
                    </div>
                  ))}</AnimatePresence>
                </motion.div>
              )}
            </AnimatePresence>
          </section>
        ))
      ) : tasks.isLoading ? <SkeletonRows rows={6} /> : !list.length ? <Empty icon={<ListTodo size={28} />} title="Sin pendientes abiertos" /> : (
        <Reorder.Group axis="y" values={list} onReorder={setOrder} className="col" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {list.map((t: any) => (
            <Reorder.Item key={t.id} value={t} onDragEnd={saveOrder} whileDrag={{ scale: 1.02, boxShadow: 'var(--sh-lift)', zIndex: 5 }} style={{ position: 'relative' }}>
              <div className="task-row" onClick={() => setOpen(t)} style={{ cursor: 'pointer' }}>
                <span className="grip" aria-hidden><GripVertical size={16} /></span>
                <Checkbox round checked={false} onChange={async () => { await patch(`/tasks/${t.id}`, { status: 'DONE' }); toast.success('¡Completado!', { body: t.title, action: { label: 'Deshacer', onClick: async () => { await patch(`/tasks/${t.id}`, { status: 'TODO' }); refresh(); } } }); refresh(); }} ariaLabel={`Completar ${t.title}`} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="task-title ellipsis">{t.title}</div>
                  <div className="xs muted row">{t.dueAt && <><CalendarDays size={11} />{relDay(toLocalISO(t.dueAt))}</>}{t.projectName && <span className="tag-chip"># {t.projectName}</span>}{t.activityCode && <span className="tag-chip">{t.activityCode}</span>}{t.reminderAt && <Bell size={11} />}</div>
                  {t.progress !== null && <div style={{ maxWidth: 160, marginTop: 4 }}><Progress value={t.progress} /></div>}
                </div>
                <PriorityChip priority={t.priority} sm />
              </div>
            </Reorder.Item>
          ))}
        </Reorder.Group>
      )}
      <p className="kbd-hint">Consejo: arrastra para reordenar en “Todos mis pendientes”; doble clic para editar en “Mi día”.</p>
      <TaskDrawer task={open} onClose={() => setOpen(null)} onChanged={refresh} />
    </div>
  );
}

function TaskDrawer({ task, onClose, onChanged }: { task: any; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [f, setF] = useState<any>(null);
  const [newSub, setNewSub] = useState('');
  const [saving, setSaving] = useState(false);
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get('/projects'), enabled: !!task });
  const full = useQuery({ queryKey: ['task', task?.id], queryFn: async () => (await get('/tasks', { status: 'TODO,DONE' })).items.find((x: any) => x.id === task.id), enabled: !!task });
  React.useEffect(() => {
    const t = full.data;
    if (t) setF({ ...t, date: t.dueAt ? toLocalISO(t.dueAt) : '', time: t.dueAt && t.hasTime ? new Date(t.dueAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Lima' }) : '', reminder: t.reminderAt ? new Date(t.reminderAt).toISOString().slice(0, 16) : '' });
  }, [full.data]);
  const save = async () => {
    setSaving(true);
    try {
      const dueAt = f.date ? new Date(`${f.date}T${f.time || '23:59'}:00-05:00`).toISOString() : null;
      await patch(`/tasks/${f.id}`, { title: f.title, notes: f.notes, priority: f.priority, projectId: f.projectId || null, dueAt, hasTime: !!f.time, reminderAt: f.reminder ? new Date(f.reminder).toISOString() : null });
      toast.success('Pendiente actualizado'); onChanged(); onClose();
    } catch (e) { toast.error(errMsg(e)); } finally { setSaving(false); }
  };
  const sub = async (fn: () => Promise<any>) => { const t = await fn(); setF((x: any) => ({ ...x, subtasks: t.subtasks })); onChanged(); };
  return (
    <Drawer open={!!task} onClose={onClose} title="Editar pendiente" footer={f && <>
      <Button variant="danger-subtle" icon={<Trash2 size={15} />} onClick={async () => { if (await confirm({ title: '¿Eliminar este pendiente?', danger: true, confirmLabel: 'Eliminar' })) { await del(`/tasks/${f.id}`); toast.success('Pendiente eliminado'); onChanged(); onClose(); } }}>Eliminar</Button>
      <span className="grow" /><Button variant="subtle" onClick={onClose}>Cancelar</Button><Button variant="primary" loading={saving} onClick={save}>Guardar</Button></>}>
      {!f ? <SkeletonRows rows={5} /> : (
        <div className="col gap-4" onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && save()}>
          <Field label="Título" required>{(id) => <Input id={id} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />}</Field>
          <div className="grid grid-2">
            <Field label="Fecha límite">{(id) => <Input id={id} type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />}</Field>
            <Field label="Hora">{(id) => <Input id={id} type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} disabled={!f.date} />}</Field>
            <Field label="Prioridad">{(id) => <Select id={id} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
            <Field label="Proyecto">{(id) => <Select id={id} value={f.projectId || ''} onChange={(e) => setF({ ...f, projectId: e.target.value })}><option value="">Sin proyecto</option>{projects.data?.items?.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
          </div>
          <Field label="Recordatorio" hint={f.reminderAt ? `Programado: ${dateTime(f.reminderAt)}` : 'Te avisaremos en la app y por correo.'}>{(id) => <Input id={id} type="datetime-local" value={f.reminder} onChange={(e) => setF({ ...f, reminder: e.target.value })} />}</Field>
          <Field label="Notas">{(id) => <Textarea id={id} value={f.notes || ''} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
          <div>
            <div className="row between mb-2"><b className="small">Subtareas</b>{f.subtasks.length > 0 && <span className="xs muted">{f.subtasks.filter((s: any) => s.done).length}/{f.subtasks.length}</span>}</div>
            {f.subtasks.length > 0 && <div className="mb-2"><Progress value={(f.subtasks.filter((s: any) => s.done).length / f.subtasks.length) * 100} /></div>}
            <AnimatePresence>
              {f.subtasks.map((s: any) => (
                <motion.div key={s.id} className="row" layout initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, height: 0 }} style={{ padding: '4px 0' }}>
                  <Checkbox checked={s.done} onChange={(v) => sub(() => patch(`/tasks/${f.id}/subtasks/${s.id}`, { done: v }))} label={<span style={{ textDecoration: s.done ? 'line-through' : undefined, color: s.done ? 'var(--c-text-faint)' : undefined }}>{s.title}</span>} />
                  <span className="grow" />
                  <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Eliminar subtarea" onClick={() => sub(() => del(`/tasks/${f.id}/subtasks/${s.id}`))}><Trash2 size={14} /></button>
                </motion.div>
              ))}
            </AnimatePresence>
            <div className="row mt-2">
              <Input placeholder="Nueva subtarea…" value={newSub} onChange={(e) => setNewSub(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && newSub.trim()) { sub(() => post(`/tasks/${f.id}/subtasks`, { title: newSub })); setNewSub(''); } }} />
              <Button icon={<Plus size={15} />} disabled={!newSub.trim()} onClick={() => { sub(() => post(`/tasks/${f.id}/subtasks`, { title: newSub })); setNewSub(''); }}>Agregar</Button>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}
