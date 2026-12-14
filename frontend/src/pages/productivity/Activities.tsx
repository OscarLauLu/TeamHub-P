import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, LayoutGroup, motion } from 'framer-motion';
import { AlertTriangle, ArrowDownUp, CalendarDays, ChevronLeft, ChevronRight, Columns3, Download, List, MoreVertical, Plus, Repeat, Search, X, ClipboardList } from 'lucide-react';
import { useAuth, useDirectory } from '../../auth/AuthContext';
import { Avatar, Button, Empty, Input, PriorityChip, Segmented, Select, SkeletonRows, StatusChip, cx } from '../../ui/core';
import { Menu, useConfirm, useToast } from '../../ui/overlay';
import { AvatarStack, TeamSelect, UserSelect } from '../../ui/pickers';
import { download, errMsg, get, post } from '../../lib/api';
import { useDebounced, useSessionState } from '../../lib/hooks';
import { PRIORITY_LABEL, STATUS_LABEL, addDays, dm, dmy, minutesToHuman, relDay, todayISO } from '../../lib/format';
import ActivityDrawer from './ActivityDrawer';

const COLUMNS = ['PENDING', 'IN_PROGRESS', 'BLOCKED', 'DONE'] as const;
const ALLOWED: Record<string, string[]> = { PENDING: ['IN_PROGRESS', 'DONE', 'BLOCKED'], IN_PROGRESS: ['PENDING', 'BLOCKED', 'DONE'], BLOCKED: ['IN_PROGRESS'], DONE: ['IN_PROGRESS'], CANCELLED: [] };
const COL_COLOR: Record<string, string> = { PENDING: 'var(--st-pending)', IN_PROGRESS: 'var(--st-progress)', BLOCKED: 'var(--st-blocked)', DONE: 'var(--st-done)' };

export default function Activities() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const [f, setF] = useSessionState('act-filters', { view: 'kanban', teamId: me?.preferences?.defaultTeamId || '', ownerId: '', type: '', priority: '', projectId: '', tag: '', q: '', overdue: false });
  const dq = useDebounced(f.q, 250);
  // Drill-down desde dashboards/notificaciones (UC-49)
  React.useEffect(() => {
    const patchF: any = {};
    if (sp.get('vencidas')) { patchF.overdue = true; patchF.view = 'list'; }
    if (sp.get('ownerId')) patchF.ownerId = sp.get('ownerId');
    if (sp.get('teamId')) patchF.teamId = sp.get('teamId');
    if (sp.get('estado')) patchF.view = 'kanban';
    if (Object.keys(patchF).length) setF((x) => ({ ...x, ...patchF }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const openId = sp.get('id');
  const creating = sp.get('nuevo') === '1';
  const setParam = (k: string, v: string | null) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); if (k === 'id') n.delete('tab'); setSp(n, { replace: true }); };
  const filters = { teamId: f.teamId, ownerId: f.ownerId, type: f.type, priority: f.priority, projectId: f.projectId, tag: f.tag, q: dq };
  const active = [f.ownerId, f.type, f.priority, f.projectId, f.tag, f.overdue].filter(Boolean).length;
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get('/projects') });
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get('/tags') });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['work-items'] }); qc.invalidateQueries({ queryKey: ['activities'] }); };

  return (
    <div>
      <div className="toolbar">
        <Segmented id="act-view" value={f.view} onChange={(v) => setF({ ...f, view: v })} options={[{ value: 'kanban', label: 'Kanban', icon: <Columns3 size={14} /> }, { value: 'list', label: 'Lista', icon: <List size={14} /> }, { value: 'calendar', label: 'Calendario', icon: <CalendarDays size={14} /> }]} />
        <div className="input-group" style={{ minWidth: 200 }}><span className="input-icon"><Search size={15} /></span><Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Buscar título o código" style={{ height: 34 }} aria-label="Buscar actividades" /></div>
        <TeamSelect value={f.teamId} onChange={(v) => setF({ ...f, teamId: v, ownerId: '', projectId: '', tag: '' })} allowAll className="select" />
        <UserSelect teamId={f.teamId || undefined} value={f.ownerId} onChange={(v) => setF({ ...f, ownerId: v })} placeholder="Responsable: todos" />
        <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="Tipo"><option value="">Tipo: todos</option><option value="ON_DEMAND">A demanda</option><option value="RECURRENT">Recurrentes</option></Select>
        <Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} aria-label="Prioridad"><option value="">Prioridad: todas</option>{Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>
        <Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} aria-label="Proyecto"><option value="">Proyecto: todos</option>{projects.data?.items?.filter((p: any) => !f.teamId || p.teamId === f.teamId).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <Select value={f.tag} onChange={(e) => setF({ ...f, tag: e.target.value })} aria-label="Etiqueta"><option value="">Etiqueta: todas</option>{tags.data?.items?.filter((t: any) => !f.teamId || t.teamId === f.teamId).map((t: any) => <option key={t.id} value={t.id}>#{t.name}</option>)}</Select>
        <button type="button" className={cx('filter-chip', f.overdue && 'on')} onClick={() => setF({ ...f, overdue: !f.overdue })} aria-pressed={f.overdue}><AlertTriangle size={14} />Vencidas</button>
        <AnimatePresence>{active > 0 && <motion.button initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} type="button" className="filter-chip" onClick={() => setF({ ...f, ownerId: '', type: '', priority: '', projectId: '', tag: '', overdue: false })}><X size={14} />Limpiar ({active})</motion.button>}</AnimatePresence>
        <span className="grow" />
        <Button variant="subtle" icon={<Download size={15} />} onClick={() => download('/exports/activities.xlsx', { teamId: f.teamId })}>Excel</Button>
        <Button variant="primary" icon={<Plus size={16} />} onClick={() => setParam('nuevo', '1')}>Nueva actividad</Button>
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={f.view} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.2 }}>
          {f.view === 'kanban' && <Kanban filters={filters} overdueOnly={f.overdue} onOpen={(id) => setParam('id', id)} onChanged={refresh} onNew={() => setParam('nuevo', '1')} />}
          {f.view === 'list' && <ListView filters={{ ...filters, overdue: f.overdue ? 'true' : '' }} onOpen={(id) => setParam('id', id)} />}
          {f.view === 'calendar' && <CalendarView filters={filters} onOpen={(id) => setParam('id', id)} />}
        </motion.div>
      </AnimatePresence>
      <ActivityDrawer id={openId} creating={creating} defaults={{ teamId: f.teamId }} initialTab={sp.get('tab') || undefined} onClose={() => { const n = new URLSearchParams(sp); n.delete('id'); n.delete('nuevo'); n.delete('tab'); setSp(n, { replace: true }); refresh(); }} />
    </div>
  );
}

// ================= Kanban con arrastrar y soltar (UC-19) =================
function Kanban({ filters, overdueOnly, onOpen, onChanged, onNew }: { filters: any; overdueOnly: boolean; onOpen: (id: string) => void; onChanged: () => void; onNew: () => void }) {
  const toast = useToast(); const confirm = useConfirm(); const dir = useDirectory(); const qc = useQueryClient();
  const today = todayISO();
  const key = ['work-items', filters];
  const q = useQuery({ queryKey: key, queryFn: () => get('/work-items', { ...filters, from: addDays(today, -14), to: addDays(today, 14) }) });
  const [drag, setDrag] = useState<any>(null);
  const [over, setOver] = useState<string | null>(null);
  // Recurrentes: se muestran las vencidas, las de hoy, las cerradas recientes y solo la PRÓXIMA ocurrencia futura de cada actividad.
  const items = useMemo(() => {
    const nextShown = new Set<string>();
    return (q.data?.items || []).filter((i: any) => {
      if (i.status === 'CANCELLED') return false;
      if (overdueOnly) return i.date && i.date < today && i.status !== 'DONE';
      if (i.kind !== 'occurrence' || i.status !== 'PENDING' || !i.date || i.date <= today) return true;
      if (nextShown.has(i.activityId)) return false;
      nextShown.add(i.activityId);
      return true;
    });
  }, [q.data, overdueOnly, today]);
  const move = async (it: any, to: string) => {
    if (it.status === to) return;
    if (!ALLOWED[it.status]?.includes(to)) { toast.warning(`No se puede pasar de “${STATUS_LABEL[it.status]}” a “${STATUS_LABEL[to]}”.`); return; }
    let reason;
    if (to === 'BLOCKED') { const r = await confirm({ title: `Bloquear ${it.code}`, body: it.title, reason: { label: 'Motivo del bloqueo', required: true }, confirmLabel: 'Bloquear' }); if (!r) return; reason = r.reason; }
    // Actualización optimista: la tarjeta se mueve de inmediato
    const prev = qc.getQueryData(key);
    qc.setQueryData(key, (d: any) => ({ ...d, items: d.items.map((x: any) => (x.id === it.id ? { ...x, status: to } : x)) }));
    try {
      await post(it.kind === 'occurrence' ? `/occurrences/${it.id}/transitions` : `/activities/${it.id}/transitions`, { to, reason });
      if (to === 'DONE') toast.success('¡Completada!', { body: `${it.code} · ${it.title}`, action: { label: 'Deshacer', onClick: async () => { await post(it.kind === 'occurrence' ? `/occurrences/${it.id}/transitions` : `/activities/${it.id}/transitions`, { event: 'reopen' }); onChanged(); } } });
      onChanged();
    } catch (e) { qc.setQueryData(key, prev); toast.error(errMsg(e)); }
  };
  if (q.isLoading) return <div className="kanban">{COLUMNS.map((c) => <div key={c} className="kcol"><SkeletonRows rows={3} h={90} /></div>)}</div>;
  if (!items.length && !q.data?.items?.length) return <Empty icon={<ClipboardList size={28} />} title="Aún no hay actividades" action={<Button variant="primary" icon={<Plus size={16} />} onClick={onNew}>Nueva actividad</Button>}>Crea la primera y define si se repite o es a demanda.</Empty>;
  return (
    <LayoutGroup>
      <div className="kanban" role="list">
        {COLUMNS.map((col) => {
          const colItems = items.filter((i: any) => i.status === col);
          const ok = drag && ALLOWED[drag.status]?.includes(col);
          return (
            <div key={col} className={cx('kcol', over === col && drag && drag.status !== col && (ok ? 'drop-ok' : 'drop-bad'))} role="listitem" aria-label={STATUS_LABEL[col]}
              onDragOver={(e) => { e.preventDefault(); setOver(col); }} onDragLeave={() => setOver((o) => (o === col ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOver(null); if (drag) move(drag, col); setDrag(null); }}>
              <div className="kcol-head"><span className="dot" style={{ background: COL_COLOR[col] }} />{STATUS_LABEL[col]}<motion.span key={colItems.length} className="count" initial={{ scale: 1.4 }} animate={{ scale: 1 }}>{colItems.length}</motion.span></div>
              <AnimatePresence>
                {colItems.map((it: any) => {
                  const overdue = it.date && it.date < today && it.status !== 'DONE';
                  return (
                    <motion.div key={it.id} layoutId={it.id} layout initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} transition={{ type: 'spring', stiffness: 500, damping: 38 }}>
                      <div className={cx('kcard', overdue && 'overdue', drag?.id === it.id && 'dragging')} draggable tabIndex={0} role="button" aria-label={`${it.code} ${it.title}, ${STATUS_LABEL[it.status]}`}
                        onDragStart={(e) => { setDrag(it); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { setDrag(null); setOver(null); }}
                        onClick={() => onOpen(it.activityId)} onKeyDown={(e) => e.key === 'Enter' && onOpen(it.activityId)}>
                        <div className="kcode">{it.kind === 'occurrence' && <Repeat size={11} />}{it.code}<span className="grow" />
                          <span onClick={(e) => e.stopPropagation()}>
                            <Menu trigger={({ toggle }) => <button type="button" className="icon-btn" style={{ width: 24, height: 24 }} aria-label="Mover a…" onClick={toggle}><MoreVertical size={14} /></button>}
                              items={[{ section: 'Mover a' }, ...(ALLOWED[it.status] || []).map((s) => ({ label: STATUS_LABEL[s], icon: <span className="dot" style={{ background: COL_COLOR[s] }} />, onClick: () => move(it, s) }))]} />
                          </span>
                        </div>
                        <div className="ktitle">{it.title}</div>
                        <div className="row wrap" style={{ gap: 6 }}>
                          <PriorityChip priority={it.priority} sm />
                          {it.projectName && <span className="tag-chip" style={{ borderLeft: `3px solid ${it.projectColor}` }}>{it.projectName}</span>}
                          {it.tags?.slice(0, 2).map((t: any) => <span key={t.id} className="tag-chip">#{t.name}</span>)}
                        </div>
                        {it.status === 'BLOCKED' && it.blockedReason && <div className="xs warning-text">⚠ {it.blockedReason}</div>}
                        <div className="kmeta">
                          <Avatar name={dir.name(it.ownerId)} url={dir.byId[it.ownerId]?.avatarUrl} size="sm" />
                          {it.assigneeIds?.length > 0 && <AvatarStack ids={it.assigneeIds} max={2} />}
                          <span className="grow" />
                          {it.date && <span className={overdue ? 'danger-text bold' : ''}>{relDay(it.date)}</span>}
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
              {!colItems.length && <div className="xs faint" style={{ textAlign: 'center', padding: 16 }}>{drag ? (ok ? 'Suelta aquí' : 'Transición no permitida') : 'Sin elementos'}</div>}
            </div>
          );
        })}
      </div>
      <p className="kbd-hint mt-2">Arrastra las tarjetas para cambiar su estado o usa el menú ⋮ (accesible con teclado). Las actividades recurrentes se muestran como ocurrencias de ±14 días.</p>
    </LayoutGroup>
  );
}

// ================= Lista =================
function ListView({ filters, onOpen }: { filters: any; onOpen: (id: string) => void }) {
  const dir = useDirectory();
  const [sort, setSort] = useState('');
  const q = useQuery({ queryKey: ['activities', filters, sort], queryFn: () => get('/activities', { ...filters, sort }) });
  const today = todayISO();
  const Th = ({ k, children, right }: any) => <th className={cx('sortable', right && 'right')} onClick={() => setSort(sort === k ? '' : k)} aria-sort={sort === k ? 'descending' : 'none'}>{children}{sort === k && <ArrowDownUp size={11} style={{ marginLeft: 4 }} />}</th>;
  if (q.isLoading) return <SkeletonRows rows={8} />;
  if (!q.data?.items?.length) return <Empty icon={<ClipboardList size={28} />} title="Sin resultados">Prueba quitando filtros.</Empty>;
  return (
    <div className="card pad-0">
      <div className="table-wrap">
        <table className="table responsive">
          <thead><tr><Th k="code">Código</Th><Th k="title">Título</Th><th>Tipo</th><th>Estado</th><Th k="priority">Prioridad</Th><th>Responsable</th><th>Proyecto</th><Th k="due">Vence / próxima</Th><th className="right">Tiempo</th></tr></thead>
          <tbody>
            <AnimatePresence initial={false}>
              {q.data.items.map((a: any, i: number) => {
                const due = a.type === 'RECURRENT' ? a.nextOccurrence : a.dueDate;
                const overdue = due && due < today && !['DONE', 'CANCELLED'].includes(a.status);
                return (
                  <motion.tr key={a.id} className="clickable" onClick={() => onOpen(a.id)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 20) * 0.012 }} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen(a.id)}>
                    <td data-label="Código" className="muted small">{a.code}</td>
                    <td data-label="Título"><b>{a.title}</b>{a.tags?.length > 0 && <div className="row" style={{ gap: 4, marginTop: 2 }}>{a.tags.map((t: any) => <span key={t.id} className="tag-chip">#{t.name}</span>)}</div>}</td>
                    <td data-label="Tipo">{a.type === 'RECURRENT' ? <span className="chip info sm"><Repeat size={11} />{a.recurrencePaused ? 'Pausada' : 'Recurrente'}</span> : <span className="chip neutral sm">A demanda</span>}</td>
                    <td data-label="Estado">{a.type === 'RECURRENT' && a.status !== 'CANCELLED' ? <span className="muted small">por ocurrencia</span> : <StatusChip status={a.status} sm />}</td>
                    <td data-label="Prioridad"><PriorityChip priority={a.priority} sm /></td>
                    <td data-label="Responsable"><span className="row"><Avatar name={dir.name(a.ownerId)} url={dir.byId[a.ownerId]?.avatarUrl} size="sm" /><span className="small">{dir.name(a.ownerId)}</span></span></td>
                    <td data-label="Proyecto" className="small">{a.projectName || <span className="faint">—</span>}</td>
                    <td data-label="Vence" className={overdue ? 'danger-text bold' : ''}>{due ? `${relDay(due)}` : '—'}</td>
                    <td data-label="Tiempo" className="right num small">{a.loggedMinutes ? minutesToHuman(a.loggedMinutes) : '—'}{a.estimatedMinutes ? <span className="faint"> / {minutesToHuman(a.estimatedMinutes)}</span> : ''}</td>
                  </motion.tr>
                );
              })}
            </AnimatePresence>
          </tbody>
        </table>
      </div>
      <div className="small muted" style={{ padding: '10px 14px' }}>{q.data.items.length} actividades</div>
    </div>
  );
}

// ================= Calendario mensual =================
function CalendarView({ filters, onOpen }: { filters: any; onOpen: (id: string) => void }) {
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [dirn, setDirn] = useState(0);
  const first = `${month}-01`;
  const startDow = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const gridStart = addDays(first, -startDow);
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const q = useQuery({ queryKey: ['work-items', 'cal', filters, month], queryFn: () => get('/work-items', { ...filters, from: days[0], to: days[41] }) });
  const today = todayISO();
  const byDay = useMemo(() => {
    const m: Record<string, any[]> = {};
    for (const it of q.data?.items || []) if (it.date && it.status !== 'CANCELLED') (m[it.date] ||= []).push(it);
    return m;
  }, [q.data]);
  const go = (n: number) => { setDirn(n); const d = new Date(first + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); setMonth(d.toISOString().slice(0, 7)); };
  const label = new Date(first + 'T12:00:00Z').toLocaleString('es-PE', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return (
    <div>
      <div className="row mb-3">
        <Button iconOnly size="sm" icon={<ChevronLeft size={16} />} aria-label="Mes anterior" onClick={() => go(-1)} />
        <motion.h3 key={month} initial={{ opacity: 0, y: dirn * 8 }} animate={{ opacity: 1, y: 0 }} style={{ minWidth: 170, textAlign: 'center', textTransform: 'capitalize' }}>{label}</motion.h3>
        <Button iconOnly size="sm" icon={<ChevronRight size={16} />} aria-label="Mes siguiente" onClick={() => go(1)} />
        <Button size="sm" variant="subtle" onClick={() => { setDirn(0); setMonth(today.slice(0, 7)); }}>Hoy</Button>
        {q.isFetching && <span className="spinner" style={{ width: 16, height: 16 }} />}
      </div>
      <AnimatePresence mode="wait" custom={dirn}>
        <motion.div key={month} className="cal" initial={{ opacity: 0, x: dirn * 30 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -dirn * 30 }} transition={{ duration: 0.22 }}>
          {['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'].map((d) => <div key={d} className="cal-h">{d}</div>)}
          {days.map((d) => (
            <div key={d} className={cx('cal-d', d.slice(0, 7) !== month && 'other', d === today && 'today')}>
              <span className="cal-n">{+d.slice(8)}</span>
              {(byDay[d] || []).slice(0, 3).map((it) => (
                <div key={it.id} className={cx('cal-ev', it.status, d < today && it.status !== 'DONE' && 'overdue')} title={`${it.code} · ${it.title}`} onClick={() => onOpen(it.activityId)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpen(it.activityId)}>
                  {it.kind === 'occurrence' && '↻ '}{it.title}
                </div>
              ))}
              {(byDay[d] || []).length > 3 && <span className="xs muted">+{byDay[d].length - 3} más</span>}
            </div>
          ))}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
