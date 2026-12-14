import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Archive, Ban, CalendarClock, Check, Clock, FileText, History, MessageSquare, MoreHorizontal, Paperclip, Pause, Play, PlayCircle, Plus, Repeat, Send, SkipForward, Square, Trash2, Upload, Download } from 'lucide-react';
import { useAuth, useDirectory } from '../../auth/AuthContext';
import { Avatar, Button, Checkbox, Chip, Field, Input, PriorityChip, Segmented, Select, SkeletonRows, StatusChip, Textarea, cx } from '../../ui/core';
import { Drawer, Menu, useConfirm, useToast } from '../../ui/overlay';
import { MultiUserSelect, TeamSelect, UserSelect } from '../../ui/pickers';
import { del, errMsg, get, patch, post, uploadFile, ApiError } from '../../lib/api';
import { PRIORITY_LABEL, STATUS_LABEL, dateTime, dmy, minutesToHuman, parseDuration, relDay, timeAgo, todayISO } from '../../lib/format';
import { QuickAdd } from './Tasks';

// ================= Constructor de recurrencia (RRULE, RFC 5545) =================
const DAYS = [['MO', 'L'], ['TU', 'M'], ['WE', 'X'], ['TH', 'J'], ['FR', 'V'], ['SA', 'S'], ['SU', 'D']];
const DAY_NAMES: Record<string, string> = { MO: 'lunes', TU: 'martes', WE: 'miércoles', TH: 'jueves', FR: 'viernes', SA: 'sábado', SU: 'domingo' };
type Rec = { freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY'; interval: number; byday: string[]; monthMode: 'day' | 'lastBusiness'; monthDay: number; endMode: 'never' | 'date' | 'count'; count: number };
export function parseRule(rule?: string | null): Rec {
  const r: any = Object.fromEntries((rule || '').split(';').filter(Boolean).map((kv) => kv.split('=')));
  return {
    freq: r.FREQ || 'WEEKLY', interval: +r.INTERVAL || 1, byday: r.BYDAY && !r.BYSETPOS ? r.BYDAY.split(',') : ['MO'],
    monthMode: r.BYSETPOS === '-1' ? 'lastBusiness' : 'day', monthDay: +r.BYMONTHDAY || 1, endMode: r.COUNT ? 'count' : 'never', count: +r.COUNT || 10,
  };
}
export function buildRule(r: Rec) {
  const p = [`FREQ=${r.freq}`];
  if (r.interval > 1) p.push(`INTERVAL=${r.interval}`);
  if (r.freq === 'WEEKLY' && r.byday.length) p.push(`BYDAY=${DAYS.map((d) => d[0]).filter((d) => r.byday.includes(d)).join(',')}`);
  if (r.freq === 'MONTHLY') p.push(r.monthMode === 'lastBusiness' ? 'BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1' : `BYMONTHDAY=${r.monthDay}`);
  if (r.endMode === 'count') p.push(`COUNT=${r.count}`);
  return p.join(';');
}
export function describeRule(r: Rec, start?: string, end?: string | null) {
  const each = r.interval > 1 ? `Cada ${r.interval} ` : 'Cada ';
  let s = '';
  if (r.freq === 'DAILY') s = r.interval > 1 ? `${each}días` : 'Todos los días';
  if (r.freq === 'WEEKLY') { const d = DAYS.map((x) => x[0]).filter((x) => r.byday.includes(x)).map((x) => DAY_NAMES[x]); s = `${r.interval > 1 ? `${each}semanas, ` : 'Cada '}${d.length > 1 ? d.slice(0, -1).join(', ') + ' y ' + d.slice(-1) : d[0] || '—'}`; }
  if (r.freq === 'MONTHLY') s = `${r.interval > 1 ? `${each}meses` : 'Cada mes'}, ${r.monthMode === 'lastBusiness' ? 'el último día hábil' : `el día ${r.monthDay}`}`;
  if (r.freq === 'YEARLY') s = r.interval > 1 ? `${each}años` : 'Cada año';
  if (start) s += ` desde el ${dmy(start)}`;
  if (r.endMode === 'count') s += `, ${r.count} veces`;
  else if (end) s += ` hasta el ${dmy(end)}`;
  return s;
}

function RecurrenceBuilder({ rec, setRec, start, setStart, end, setEnd }: { rec: Rec; setRec: (r: Rec) => void; start: string; setStart: (s: string) => void; end: string; setEnd: (s: string) => void }) {
  const rule = buildRule(rec);
  const prev = useQuery({ queryKey: ['rrule-preview', rule, start, end], queryFn: () => get('/activities/preview-recurrence', { rule, startDate: start, endDate: rec.endMode === 'date' ? end : undefined }), retry: false });
  const err = prev.error as ApiError | null;
  return (
    <motion.div className="card flat" style={{ background: 'var(--c-surface-2)' }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
      <div className="grid grid-2">
        <Field label="Frecuencia">{(id) => <Select id={id} value={rec.freq} onChange={(e) => setRec({ ...rec, freq: e.target.value as any })}><option value="DAILY">Diaria</option><option value="WEEKLY">Semanal</option><option value="MONTHLY">Mensual</option><option value="YEARLY">Anual</option></Select>}</Field>
        <Field label="Repetir cada">{(id) => <div className="row"><Input id={id} type="number" min={1} max={52} value={rec.interval} onChange={(e) => setRec({ ...rec, interval: Math.max(1, +e.target.value || 1) })} style={{ width: 80 }} /><span className="muted small">{{ DAILY: 'día(s)', WEEKLY: 'semana(s)', MONTHLY: 'mes(es)', YEARLY: 'año(s)' }[rec.freq]}</span></div>}</Field>
      </div>
      {rec.freq === 'WEEKLY' && (
        <div className="mt-3"><div className="field-label mb-2">Días</div>
          <div className="row">{DAYS.map(([k, l]) => { const on = rec.byday.includes(k); return (
            <motion.button key={k} type="button" whileTap={{ scale: 0.85 }} aria-pressed={on} aria-label={DAY_NAMES[k]} onClick={() => setRec({ ...rec, byday: on ? rec.byday.filter((x) => x !== k) : [...rec.byday, k] })}
              style={{ width: 36, height: 36, borderRadius: '50%', border: `1.5px solid ${on ? 'var(--c-primary)' : 'var(--c-border-strong)'}`, background: on ? 'var(--c-primary)' : 'var(--c-surface)', color: on ? '#fff' : 'var(--c-text)', fontWeight: 700, cursor: 'pointer', transition: 'all .15s' }}>{l}</motion.button>
          ); })}</div>
        </div>
      )}
      {rec.freq === 'MONTHLY' && (
        <div className="row wrap mt-3 gap-3">
          <Segmented id="month-mode" value={rec.monthMode} onChange={(v) => setRec({ ...rec, monthMode: v })} options={[{ value: 'day', label: 'Día del mes' }, { value: 'lastBusiness', label: 'Último día hábil' }]} />
          {rec.monthMode === 'day' && <Input type="number" min={1} max={31} value={rec.monthDay} onChange={(e) => setRec({ ...rec, monthDay: Math.min(31, Math.max(1, +e.target.value || 1)) })} style={{ width: 80 }} aria-label="Día del mes" />}
        </div>
      )}
      <div className="grid grid-2 mt-3">
        <Field label="Inicio">{(id) => <Input id={id} type="date" value={start} onChange={(e) => setStart(e.target.value)} />}</Field>
        <Field label="Termina">{(id) => (
          <div className="row">
            <Select id={id} value={rec.endMode} onChange={(e) => setRec({ ...rec, endMode: e.target.value as any })} style={{ width: 130 }}><option value="never">Nunca</option><option value="date">En fecha</option><option value="count">Tras N veces</option></Select>
            {rec.endMode === 'date' && <Input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} aria-label="Fecha de fin" />}
            {rec.endMode === 'count' && <Input type="number" min={1} value={rec.count} onChange={(e) => setRec({ ...rec, count: Math.max(1, +e.target.value || 1) })} style={{ width: 80 }} aria-label="Repeticiones" />}
          </div>
        )}</Field>
      </div>
      <div className="mt-3 small" aria-live="polite">
        <div className="row"><Repeat size={14} color="var(--c-accent)" /><b>{describeRule(rec, start, rec.endMode === 'date' ? end : null)}</b></div>
        {err ? <div className="field-error mt-2">{err.message}</div> : (
          <div className="row wrap mt-2">{prev.isFetching && !prev.data ? <span className="skeleton" style={{ width: 220, height: 20 }} /> : prev.data?.dates?.map((d: string, i: number) => (
            <motion.span key={d} className="chip info sm" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>{dmy(d)}</motion.span>
          ))}<span className="xs muted">próximas fechas</span></div>
        )}
      </div>
    </motion.div>
  );
}

// ================= Panel de actividad (crear / editar / detalle) =================
type Props = { id: string | null; creating: boolean; defaults?: any; onClose: () => void; initialTab?: string };
export default function ActivityDrawer({ id, creating, defaults, onClose, initialTab }: Props) {
  const open = creating || !!id;
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['activity', id], queryFn: () => get(`/activities/${id}`), enabled: !!id });
  const a = q.data;
  const [tab, setTab] = useState(initialTab || 'detalle');
  useEffect(() => { setTab(initialTab || 'detalle'); }, [id, creating, initialTab]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['activity', id] }); qc.invalidateQueries({ queryKey: ['work-items'] }); qc.invalidateQueries({ queryKey: ['activities'] }); qc.invalidateQueries({ queryKey: ['my-day'] }); };
  const [dirty, setDirty] = useState(false);
  const tabs = creating ? [] : [
    ['detalle', 'Detalle', FileText], ...(a?.type === 'RECURRENT' ? [['ocurrencias', 'Ocurrencias', CalendarClock]] : []), ['comentarios', 'Comentarios', MessageSquare], ['adjuntos', 'Adjuntos', Paperclip], ['tiempo', 'Tiempo', Clock], ['historial', 'Historial', History],
  ] as [string, string, any][];
  return (
    <Drawer open={open} onClose={() => { setDirty(false); onClose(); }} wide dirty={dirty}
      title={creating ? 'Nueva actividad' : a ? <span className="row" style={{ minWidth: 0 }}><span className="faint small">{a.code}</span><span className="ellipsis">{a.title}</span></span> : 'Actividad'}
      headerExtra={a && !creating ? <StatusActions a={a} onChanged={refresh} /> : null}>
      {!creating && (
        <div className="tabs" style={{ marginTop: -8 }}>
          {tabs.map(([k, l, I]) => (
            <button key={k} type="button" className={cx('tab', tab === k && 'active')} onClick={() => setTab(k)}><I size={15} />{l}{tab === k && <motion.span layoutId="act-tab" className="tab-underline" />}</button>
          ))}
        </div>
      )}
      {!creating && q.isLoading ? <SkeletonRows rows={8} /> : (
        <AnimatePresence mode="wait">
          <motion.div key={creating ? 'new' : tab} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -12 }} transition={{ duration: 0.18 }}>
            {(creating || tab === 'detalle') && <ActivityForm a={creating ? null : a} defaults={defaults} onSaved={(saved) => { setDirty(false); refresh(); if (creating) onClose(); return saved; }} onDirty={setDirty} />}
            {tab === 'ocurrencias' && a && <Occurrences a={a} onChanged={refresh} />}
            {tab === 'comentarios' && a && <Comments a={a} />}
            {tab === 'adjuntos' && a && <Attachments a={a} />}
            {tab === 'tiempo' && a && <TimeTab a={a} onChanged={refresh} />}
            {tab === 'historial' && a && <HistoryTab a={a} />}
          </motion.div>
        </AnimatePresence>
      )}
    </Drawer>
  );
}

function StatusActions({ a, onChanged }: { a: any; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const run = async (event: string, opts: { reason?: boolean; label?: string } = {}) => {
    let reason: string | undefined;
    if (opts.reason) { const r = await confirm({ title: opts.label || 'Indica el motivo', reason: { label: 'Motivo', required: true }, danger: event === 'cancel', confirmLabel: opts.label }); if (!r) return; reason = r.reason; }
    setBusy(true);
    try {
      await post(`/activities/${a.id}/transitions`, { event, reason });
      toast.success(event === 'complete' ? '¡Actividad completada!' : 'Estado actualizado', { action: event === 'complete' ? { label: 'Deshacer', onClick: async () => { await post(`/activities/${a.id}/transitions`, { event: 'reopen' }); onChanged(); } } : undefined });
      onChanged();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const simple = async (path: string, msg: string) => { try { await post(path); toast.success(msg); onChanged(); } catch (e) { toast.error(errMsg(e)); } };
  const isRec = a.type === 'RECURRENT';
  return (
    <div className="row">
      {!isRec && <StatusChip status={a.status} />}
      {isRec && <Chip tone={a.recurrencePaused ? 'warn' : 'info'}><Repeat size={12} /> {a.recurrencePaused ? 'Pausada' : 'Recurrente'}</Chip>}
      {!isRec && a.status === 'PENDING' && <Button size="sm" variant="primary" icon={<Play size={14} />} loading={busy} onClick={() => run('start')}>Iniciar</Button>}
      {!isRec && a.status === 'IN_PROGRESS' && <Button size="sm" variant="primary" icon={<Check size={14} />} loading={busy} onClick={() => run('complete')}>Completar</Button>}
      {!isRec && a.status === 'BLOCKED' && <Button size="sm" variant="primary" icon={<PlayCircle size={14} />} loading={busy} onClick={() => run('unblock')}>Desbloquear</Button>}
      {a.permissions && (
        <Menu trigger={({ toggle }) => <button type="button" className="icon-btn" aria-label="Más acciones" onClick={toggle}><MoreHorizontal size={18} /></button>} items={[
          ...(!isRec && ['PENDING', 'IN_PROGRESS'].includes(a.status) ? [{ label: 'Bloquear…', icon: <Square size={15} />, onClick: () => run('block', { reason: true, label: 'Bloquear actividad' }) }] : []),
          ...(!isRec && a.status === 'PENDING' ? [{ label: 'Completar', icon: <Check size={15} />, onClick: () => run('complete') }] : []),
          ...(!isRec && a.status === 'IN_PROGRESS' ? [{ label: 'Devolver a pendiente', icon: <SkipForward size={15} />, onClick: () => run('return') }] : []),
          ...(!isRec && a.status === 'DONE' ? [{ label: 'Reabrir', icon: <Play size={15} />, onClick: () => run('reopen') }] : []),
          ...(isRec ? [{ label: a.recurrencePaused ? 'Reanudar recurrencia' : 'Pausar recurrencia', icon: a.recurrencePaused ? <Play size={15} /> : <Pause size={15} />, onClick: () => simple(`/activities/${a.id}/${a.recurrencePaused ? 'resume' : 'pause'}`, a.recurrencePaused ? 'Recurrencia reanudada' : 'Recurrencia pausada') }] : []),
          ...(a.permissions.manage ? ['sep' as const,
            ...(a.status !== 'CANCELLED' && a.status !== 'DONE' ? [{ label: 'Cancelar actividad…', icon: <Ban size={15} />, danger: true, onClick: () => run('cancel', { reason: true, label: 'Cancelar actividad' }) }] : []),
            ...(['DONE', 'CANCELLED'].includes(a.status) || isRec ? [{ label: a.archivedAt ? 'Desarchivar' : 'Archivar', icon: <Archive size={15} />, onClick: () => simple(`/activities/${a.id}/archive`, a.archivedAt ? 'Actividad desarchivada' : 'Actividad archivada') }] : []),
          ] : []),
        ]} />
      )}
    </div>
  );
}

function ActivityForm({ a, defaults, onSaved, onDirty }: { a: any; defaults?: any; onSaved: (x: any) => void; onDirty: (v: boolean) => void }) {
  const { me, claims } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const initTeam = a?.teamId || defaults?.teamId || me?.preferences?.defaultTeamId || me?.teams?.[0]?.id || '';
  const [f, setF] = useState<any>(() => ({
    type: a?.type || 'ON_DEMAND', title: a?.title || '', description: a?.description || '', priority: a?.priority || 'MEDIUM', teamId: initTeam,
    ownerId: a?.ownerId || defaults?.ownerId || claims?.sub, assigneeIds: a?.assigneeIds || [], projectId: a?.projectId || '', tagIds: a?.tags?.map((t: any) => t.id) || [],
    startDate: a?.startDate || (a ? '' : todayISO()), endDate: a?.endDate || '', requestedBy: a?.requestedBy || '', estimatedHours: a?.estimatedMinutes ? String(Math.round((a.estimatedMinutes / 60) * 100) / 100) : '',
  }));
  const [rec, setRec] = useState<Rec>(() => parseRule(a?.recurrenceRule));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [newTag, setNewTag] = useState('');
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get('/projects') });
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get('/tags') });
  const canEdit = !a || a.permissions?.edit;
  const set = (k: string, v: any) => { setF((x: any) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: '' })); onDirty(true); };
  const save = async () => {
    const e: Record<string, string> = {};
    if (!f.title.trim()) e.title = 'El título es obligatorio.';
    if (!f.teamId) e.teamId = 'Elige un equipo.';
    if (f.type === 'ON_DEMAND' && f.startDate && f.endDate && f.endDate < f.startDate) e.endDate = 'La fecha de fin debe ser igual o posterior a la de inicio.';
    if (f.type === 'RECURRENT' && rec.freq === 'WEEKLY' && !rec.byday.length) e.rule = 'Elige al menos un día.';
    setErrors(e);
    if (Object.values(e).some(Boolean)) return;
    setSaving(true);
    try {
      const body: any = { ...f, projectId: f.projectId || null, estimatedMinutes: f.estimatedHours ? Math.round(parseFloat(String(f.estimatedHours).replace(',', '.')) * 60) : null, endDate: f.endDate || null, startDate: f.startDate || null };
      if (f.type === 'RECURRENT') { body.recurrenceRule = buildRule(rec); if (rec.endMode !== 'date') body.endDate = null; }
      delete body.estimatedHours;
      const saved = a ? await patch(`/activities/${a.id}`, { ...body, version: a.version }) : await post('/activities', body);
      toast.success(a ? 'Cambios guardados' : `Actividad ${saved.code} creada`, { body: saved.title });
      qc.invalidateQueries({ queryKey: ['projects'] });
      onSaved(saved);
    } catch (err) {
      const x = err as ApiError;
      if (x.field) setErrors({ [x.field === 'recurrenceRule' ? 'rule' : x.field]: x.message });
      else if (x.code === 'ACT-003' || x.code === 'ACT-005') setErrors({ rule: x.message });
      toast.error(errMsg(err));
    } finally { setSaving(false); }
  };
  const teamProjects = (projects.data?.items || []).filter((p: any) => p.teamId === f.teamId && p.status === 'ACTIVE');
  const teamTags = (tags.data?.items || []).filter((t: any) => t.teamId === f.teamId);
  return (
    <div className="col gap-4" onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && save()}>
      <Field label="Título" required error={errors.title}>{(id) => <Input id={id} autoFocus={!a} value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="Ej. Revisión de accesos" invalid={!!errors.title} disabled={!canEdit} maxLength={150} />}</Field>
      {!a && <Field label="Tipo" required>{() => <Segmented id="act-type" value={f.type} onChange={(v) => set('type', v)} options={[{ value: 'ON_DEMAND', label: 'A demanda', icon: <CalendarClock size={14} /> }, { value: 'RECURRENT', label: 'Recurrente', icon: <Repeat size={14} /> }]} />}</Field>}
      <AnimatePresence mode="wait">
        {f.type === 'RECURRENT' ? (
          <div key="rec">
            <RecurrenceBuilder rec={rec} setRec={(r) => { setRec(r); onDirty(true); setErrors((e) => ({ ...e, rule: '' })); }} start={f.startDate || todayISO()} setStart={(s) => set('startDate', s)} end={f.endDate} setEnd={(s) => set('endDate', s)} />
            {errors.rule && <div className="field-error mt-2">{errors.rule}</div>}
          </div>
        ) : (
          <motion.div key="od" className="grid grid-3" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <Field label="Inicio">{(id) => <Input id={id} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} disabled={!canEdit} />}</Field>
            <Field label="Fin (vence)" error={errors.endDate}>{(id) => <Input id={id} type="date" value={f.endDate} min={f.startDate || undefined} onChange={(e) => set('endDate', e.target.value)} invalid={!!errors.endDate} disabled={!canEdit} />}</Field>
            <Field label="Solicitante">{(id) => <Input id={id} value={f.requestedBy} onChange={(e) => set('requestedBy', e.target.value)} placeholder="Opcional" disabled={!canEdit} />}</Field>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="grid grid-2">
        <Field label="Equipo" required error={errors.teamId}>{(id) => <TeamSelect id={id} value={f.teamId} onChange={(v) => { set('teamId', v); set('projectId', ''); set('tagIds', []); }} />}</Field>
        <Field label="Prioridad">{(id) => <Select id={id} value={f.priority} onChange={(e) => set('priority', e.target.value)} disabled={!canEdit}>{Object.entries(PRIORITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
        <Field label="Responsable" required>{(id) => <UserSelect id={id} teamId={f.teamId} value={f.ownerId} onChange={(v) => set('ownerId', v)} placeholder={null} />}</Field>
        <Field label="Co-asignados">{(id) => <MultiUserSelect id={id} teamId={f.teamId} value={f.assigneeIds} onChange={(v) => set('assigneeIds', v)} exclude={f.ownerId} />}</Field>
        <Field label="Proyecto">{(id) => <Select id={id} value={f.projectId} onChange={(e) => set('projectId', e.target.value)} disabled={!canEdit}><option value="">Sin proyecto</option>{teamProjects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
        <Field label={f.type === 'RECURRENT' ? 'Esfuerzo por ocurrencia (h)' : 'Esfuerzo estimado (h)'}>{(id) => <Input id={id} inputMode="decimal" value={f.estimatedHours} onChange={(e) => set('estimatedHours', e.target.value)} placeholder="Ej. 2 o 1,5" disabled={!canEdit} />}</Field>
      </div>
      <Field label="Etiquetas">{() => (
        <div className="row wrap">
          {teamTags.map((t: any) => { const on = f.tagIds.includes(t.id); return (
            <motion.button key={t.id} type="button" whileTap={{ scale: 0.9 }} className={cx('filter-chip', on && 'on')} style={{ height: 28 }} onClick={() => set('tagIds', on ? f.tagIds.filter((x: string) => x !== t.id) : [...f.tagIds, t.id])}>#{t.name}</motion.button>
          ); })}
          <div className="row"><Input value={newTag} onChange={(e) => setNewTag(e.target.value)} placeholder="+ etiqueta" style={{ height: 28, width: 120, fontSize: 13 }} onKeyDown={async (e) => {
            if (e.key === 'Enter' && newTag.trim() && f.teamId) { e.preventDefault(); try { const t = await post('/tags', { teamId: f.teamId, name: newTag.trim() }); qc.invalidateQueries({ queryKey: ['tags'] }); set('tagIds', [...f.tagIds, t.id]); setNewTag(''); } catch (x) { toast.error(errMsg(x)); } }
          }} aria-label="Nueva etiqueta" /></div>
        </div>
      )}</Field>
      <Field label="Descripción" hint="Admite texto con formato Markdown.">{(id) => <Textarea id={id} rows={5} value={f.description} onChange={(e) => set('description', e.target.value)} disabled={!canEdit} />}</Field>
      {canEdit && (
        <div className="row end" style={{ position: 'sticky', bottom: -20, background: 'var(--c-surface)', padding: '12px 0', borderTop: '1px solid var(--c-border)' }}>
          <span className="kbd-hint grow">Ctrl + Enter para guardar</span>
          <Button variant="primary" loading={saving} onClick={save}>{a ? 'Guardar cambios' : 'Crear actividad'}</Button>
        </div>
      )}
      {a && <div className="xs faint">Creada {dateTime(a.createdAt)} · {a.loggedMinutes ? `${minutesToHuman(a.loggedMinutes)} registradas` : 'sin tiempo registrado'}</div>}
    </div>
  );
}

function Occurrences({ a, onChanged }: { a: any; onChanged: () => void }) {
  const toast = useToast(); const confirm = useConfirm();
  const q = useQuery({ queryKey: ['occurrences', a.id], queryFn: () => get(`/activities/${a.id}/occurrences`) });
  const act = async (o: any, event: string) => {
    let reason;
    if (event === 'skip' || event === 'block') { const r = await confirm({ title: event === 'skip' ? `Omitir la ocurrencia del ${dmy(o.scheduledDate)}` : 'Bloquear ocurrencia', reason: { label: 'Motivo', required: true } }); if (!r) return; reason = r.reason; }
    try { await post(`/occurrences/${o.id}/transitions`, { event, reason }); toast.success(event === 'complete' ? '¡Ocurrencia completada!' : 'Ocurrencia actualizada'); q.refetch(); onChanged(); } catch (e) { toast.error(errMsg(e)); }
  };
  const today = todayISO();
  return q.isLoading ? <SkeletonRows /> : (
    <div className="col">
      <p className="small muted mb-2">Cada ocurrencia tiene su propio estado; así medimos el cumplimiento a tiempo.</p>
      {(q.data?.items || []).map((o: any, i: number) => (
        <motion.div key={o.id} className="task-row" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.02 }} style={o.scheduledDate === today ? { borderColor: 'var(--c-accent)' } : undefined}>
          <Checkbox round checked={o.status === 'DONE'} disabled={o.status === 'CANCELLED'} onChange={(v) => act(o, v ? 'complete' : 'reopen')} ariaLabel={`Completar ${dmy(o.scheduledDate)}`} />
          <div className="grow"><b className={o.scheduledDate < today && ['PENDING', 'IN_PROGRESS', 'BLOCKED'].includes(o.status) ? 'danger-text' : ''}>{relDay(o.scheduledDate)}</b> <span className="muted small">{dmy(o.scheduledDate)}</span>{o.skippedReason && <div className="xs muted">Omitida: {o.skippedReason}</div>}</div>
          {o.onTime !== null && <Chip tone={o.onTime ? 'ok' : 'warn'} sm>{o.onTime ? 'A tiempo' : 'Con retraso'}</Chip>}
          <StatusChip status={o.status} sm />
          {['PENDING', 'IN_PROGRESS'].includes(o.status) && <Button size="sm" variant="subtle" onClick={() => act(o, 'skip')}>Omitir</Button>}
        </motion.div>
      ))}
    </div>
  );
}

function Comments({ a }: { a: any }) {
  const dir = useDirectory(); const toast = useToast(); const { claims } = useAuth();
  const q = useQuery({ queryKey: ['comments', a.id], queryFn: () => get(`/activities/${a.id}/comments`) });
  const [body, setBody] = useState(''); const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<string | null>(null);
  const team = dir.membersOf(a.teamId);
  const matches = mention !== null ? team.filter((u: any) => u.fullName.toLowerCase().includes(mention.toLowerCase())).slice(0, 5) : [];
  const onChange = (v: string) => { setBody(v); const m = /@([\p{L}\s]{0,20})$/u.exec(v); setMention(m ? m[1] : null); };
  const pick = (u: any) => { setBody((b) => b.replace(/@[\p{L}\s]{0,20}$/u, `@${u.fullName.split(' ')[0]} `)); setMention(null); setPicked((p) => [...new Set([...p, u.id])]); };
  const [picked, setPicked] = useState<string[]>([]);
  const send = async () => {
    if (!body.trim()) return; setSending(true);
    try { await post(`/activities/${a.id}/comments`, { body, mentions: picked.filter((id) => body.includes(`@${dir.name(id).split(' ')[0]}`)) }); setBody(''); setPicked([]); q.refetch(); } catch (e) { toast.error(errMsg(e)); } finally { setSending(false); }
  };
  return (
    <div className="col gap-3">
      {q.isLoading ? <SkeletonRows rows={3} /> : !q.data?.items?.length ? <p className="muted small">Sé el primero en comentar. Usa @ para mencionar a alguien del equipo.</p> : (
        <AnimatePresence initial={false}>{q.data.items.map((c: any) => (
          <motion.div key={c.id} className="row top" layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            <Avatar name={c.authorName} url={dir.byId[c.authorId]?.avatarUrl} size="sm" />
            <div className="grow card flat" style={{ padding: '8px 12px', background: c.authorId === claims?.sub ? 'var(--c-primary-soft)' : 'var(--c-surface-2)' }}>
              <div className="row between"><b className="small">{c.authorName}</b><span className="xs faint">{timeAgo(c.createdAt)}</span></div>
              <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 2 }}>{c.body.split(/(@[\p{L}]+)/u).map((p: string, i: number) => p.startsWith('@') ? <b key={i} style={{ color: 'var(--c-accent)' }}>{p}</b> : p)}</div>
            </div>
            {c.authorId === claims?.sub && <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Eliminar comentario" onClick={async () => { await del(`/activities/${a.id}/comments/${c.id}`); q.refetch(); }}><Trash2 size={13} /></button>}
          </motion.div>
        ))}</AnimatePresence>
      )}
      <div style={{ position: 'relative' }}>
        <Textarea value={body} onChange={(e) => onChange(e.target.value)} placeholder="Escribe un comentario… usa @ para mencionar" rows={3} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') send(); if (e.key === 'Enter' && matches.length && mention !== null) { e.preventDefault(); pick(matches[0]); } }} aria-label="Nuevo comentario" />
        <AnimatePresence>{matches.length > 0 && (
          <motion.div className="menu" style={{ bottom: '100%', left: 0, marginBottom: 4 }} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
            {matches.map((u: any) => <button key={u.id} type="button" className="menu-item" onClick={() => pick(u)}><Avatar name={u.fullName} size="sm" />{u.fullName}</button>)}
          </motion.div>
        )}</AnimatePresence>
        <div className="row end mt-2"><Button variant="primary" size="sm" icon={<Send size={14} />} loading={sending} disabled={!body.trim()} onClick={send}>Comentar</Button></div>
      </div>
    </div>
  );
}

function Attachments({ a }: { a: any }) {
  const toast = useToast(); const confirm = useConfirm();
  const q = useQuery({ queryKey: ['attachments', a.id], queryFn: () => get(`/activities/${a.id}/attachments`) });
  const [uploads, setUploads] = useState<{ name: string; p: number }[]>([]);
  const [over, setOver] = useState(false);
  const onFiles = async (files: FileList | null) => {
    for (const file of Array.from(files || [])) {
      setUploads((u) => [...u, { name: file.name, p: 0 }]);
      try {
        const r = await uploadFile(file, { kind: 'ATTACHMENT', scope: 'TEAM', teamId: a.teamId, onProgress: (p) => setUploads((u) => u.map((x) => x.name === file.name ? { ...x, p } : x)) });
        await post(`/activities/${a.id}/attachments`, { fileId: r.id, name: file.name, sizeBytes: file.size, mimeType: file.type });
        toast.success('Archivo adjuntado', { body: file.name });
      } catch (e) { toast.error(errMsg(e), { body: file.name }); }
      setUploads((u) => u.filter((x) => x.name !== file.name));
    }
    q.refetch();
  };
  const open = async (f: any) => { const d = await get(`/files/${f.fileId}/download-url`); window.open(d.url, '_blank'); };
  return (
    <div className="col gap-3">
      <label className={cx('dropzone', over && 'over')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onFiles(e.dataTransfer.files); }}>
        <input type="file" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        <Upload size={22} /><div className="bold small mt-2">Arrastra archivos o haz clic para seleccionar</div><div className="xs">PDF, imágenes, Office, CSV, ZIP · máx. 10 MB</div>
      </label>
      {uploads.map((u) => <div key={u.name} className="upload-item"><Paperclip size={15} /><span className="grow ellipsis small">{u.name}</span><div style={{ width: 120 }}><div className="progress"><span style={{ width: `${u.p}%`, background: 'var(--c-accent)' }} /></div></div><span className="xs num">{u.p}%</span></div>)}
      {q.data?.items?.map((f: any) => (
        <motion.div key={f.id} className="upload-item" layout initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
          <Paperclip size={15} /><span className="grow ellipsis small">{f.name}</span><span className="xs muted">{f.sizeBytes ? `${Math.round(f.sizeBytes / 1024)} KB` : ''}</span>
          <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Descargar" onClick={() => open(f)}><Download size={15} /></button>
          {a.permissions?.edit && <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Quitar" onClick={async () => { if (await confirm({ title: `¿Quitar "${f.name}"?`, danger: true, confirmLabel: 'Quitar' })) { await del(`/activities/${a.id}/attachments/${f.id}`); q.refetch(); } }}><Trash2 size={14} /></button>}
        </motion.div>
      ))}
    </div>
  );
}

// ---------- Tiempo: registro manual + temporizador (UC-27/28) ----------
export function useTimer() {
  const [t, setT] = useState<any>(() => { try { return JSON.parse(localStorage.getItem('th:timer') || 'null'); } catch { return null; } });
  const [, tick] = useState(0);
  useEffect(() => { if (!t) return; const i = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(i); }, [t]);
  const start = (activity: any) => { const v = { activityId: activity.id, code: activity.code, title: activity.title, start: Date.now() }; localStorage.setItem('th:timer', JSON.stringify(v)); setT(v); window.dispatchEvent(new Event('th-timer')); };
  const stop = () => { localStorage.removeItem('th:timer'); setT(null); window.dispatchEvent(new Event('th-timer')); };
  useEffect(() => { const h = () => { try { setT(JSON.parse(localStorage.getItem('th:timer') || 'null')); } catch { /* */ } }; window.addEventListener('th-timer', h); return () => window.removeEventListener('th-timer', h); }, []);
  const elapsed = t ? Math.floor((Date.now() - t.start) / 1000) : 0;
  return { timer: t, elapsed, start, stop };
}
export const fmtElapsed = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

function TimeTab({ a, onChanged }: { a: any; onChanged: () => void }) {
  const toast = useToast();
  const { timer, elapsed, start, stop } = useTimer();
  const q = useQuery({ queryKey: ['time-entries', a.id], queryFn: () => get('/time-entries', { activityId: a.id, from: '2000-01-01' }) });
  const [dur, setDur] = useState(''); const [date, setDate] = useState(todayISO()); const [note, setNote] = useState(''); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const minutes = parseDuration(dur);
  const save = async (m: number, source = 'MANUAL') => {
    setBusy(true); setErr(null);
    try { await post('/time-entries', { activityId: a.id, minutes: m, workDate: date, note, source }); toast.success(`${minutesToHuman(m)} registradas`); setDur(''); setNote(''); q.refetch(); onChanged(); } catch (e) { setErr(errMsg(e)); toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const running = timer?.activityId === a.id;
  return (
    <div className="col gap-4">
      <div className="card flat" style={{ background: 'var(--c-surface-2)' }}>
        <div className="row between wrap">
          <b>Temporizador</b>
          {running ? (
            <div className="row"><span className="timer-pill"><span className="live" />{fmtElapsed(elapsed)}</span>
              <Button variant="danger" size="sm" icon={<Square size={13} />} onClick={() => { const m = Math.max(1, Math.round(elapsed / 60)); stop(); save(m, 'TIMER'); }}>Detener y registrar</Button>
              <Button variant="subtle" size="sm" onClick={stop}>Descartar</Button></div>
          ) : <Button size="sm" icon={<Play size={14} />} onClick={() => start(a)} disabled={!!timer}>{timer ? `Corriendo en ${timer.code}` : 'Iniciar'}</Button>}
        </div>
      </div>
      <div className="grid adaptive" style={{ gridTemplateColumns: '1fr 1fr 2fr auto', alignItems: 'end' }}>
        <Field label="Duración" error={dur && !Number.isFinite(minutes) ? 'Formato: 1h30, 90m o 1.5' : null}>{(id) => <Input id={id} value={dur} onChange={(e) => setDur(e.target.value)} placeholder="1h30" onKeyDown={(e) => e.key === 'Enter' && Number.isFinite(minutes) && save(minutes)} />}</Field>
        <Field label="Fecha">{(id) => <Input id={id} type="date" value={date} max={todayISO()} onChange={(e) => setDate(e.target.value)} />}</Field>
        <Field label="Nota">{(id) => <Input id={id} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Opcional" />}</Field>
        <Button variant="primary" icon={<Plus size={15} />} loading={busy} disabled={!Number.isFinite(minutes) || minutes < 1} onClick={() => save(minutes)}>Registrar</Button>
      </div>
      {err && <div className="banner bad">{err}</div>}
      <div>
        <div className="row between mb-2"><b className="small">Mis registros</b><span className="small muted">Total actividad: <b>{minutesToHuman(a.loggedMinutes || 0)}</b>{a.estimatedMinutes ? ` de ${minutesToHuman(a.estimatedMinutes)} estimadas` : ''}</span></div>
        {q.isLoading ? <SkeletonRows rows={3} h={36} /> : !q.data?.items?.length ? <p className="muted small">Aún no registras tiempo en esta actividad.</p> : (
          <table className="table"><tbody>{q.data.items.map((e: any) => (
            <tr key={e.id}><td>{dmy(e.workDate)}</td><td className="num bold">{minutesToHuman(e.minutes)}</td><td className="muted small">{e.note}</td><td>{e.source === 'TIMER' && <Chip sm tone="info">Temporizador</Chip>}</td>
              <td className="right"><button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Eliminar registro" onClick={async () => { try { await del(`/time-entries/${e.id}`); q.refetch(); onChanged(); } catch (x) { toast.error(errMsg(x)); } }}><Trash2 size={13} /></button></td></tr>
          ))}</tbody></table>
        )}
      </div>
      <div><b className="small">Pendientes ligados a esta actividad</b><div className="mt-2"><QuickAdd activityId={a.id} /></div></div>
    </div>
  );
}

const ACTION_LABEL: Record<string, string> = { CREATE: 'creó la actividad', UPDATE: 'editó', STATUS: 'cambió el estado', REASSIGN: 'reasignó', COMMENT: 'comentó', ATTACH: 'adjuntó un archivo', TIME: 'registró tiempo', OCCURRENCE: 'actualizó una ocurrencia', PAUSE: 'pausó la recurrencia', RESUME: 'reanudó la recurrencia', ARCHIVE: 'archivó', UNARCHIVE: 'desarchivó' };
const FIELD_LABEL: Record<string, string> = { title: 'título', description: 'descripción', priority: 'prioridad', ownerId: 'responsable', assigneeIds: 'co-asignados', projectId: 'proyecto', startDate: 'inicio', endDate: 'fin', dueDate: 'vencimiento', recurrenceRule: 'recurrencia', estimatedMinutes: 'esfuerzo', status: 'estado', tags: 'etiquetas', requestedBy: 'solicitante' };
function HistoryTab({ a }: { a: any }) {
  const dir = useDirectory();
  const q = useQuery({ queryKey: ['history', a.id], queryFn: () => get(`/activities/${a.id}/history`) });
  const val = (k: string, v: any) => k === 'status' ? STATUS_LABEL[v] || v : k === 'priority' ? PRIORITY_LABEL[v] || v : k === 'ownerId' ? dir.name(v) : Array.isArray(v) ? v.map((x) => (k === 'assigneeIds' ? dir.name(x) : x)).join(', ') || '—' : v ?? '—';
  return q.isLoading ? <SkeletonRows /> : (
    <div className="timeline">
      {q.data?.items?.map((h: any, i: number) => (
        <motion.div key={h.id} className="tl-item" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: Math.min(i, 10) * 0.03 }}>
          <div className="small"><b>{h.actorName}</b> {ACTION_LABEL[h.action] || h.action.toLowerCase()} <span className="xs faint">· {timeAgo(h.at)}</span></div>
          {h.changes && Object.entries(h.changes).filter(([, c]: any) => c && typeof c === 'object' && 'from' in c).map(([k, c]: any) => (
            <div key={k} className="xs muted">{FIELD_LABEL[k] || k}: <s>{String(val(k, c.from)).slice(0, 60)}</s> → <b>{String(val(k, c.to)).slice(0, 60)}</b></div>
          ))}
          {h.changes?.reason && <div className="xs muted">Motivo: {h.changes.reason}</div>}
          {h.changes?.minutes && <div className="xs muted">{minutesToHuman(h.changes.minutes)} el {dmy(h.changes.workDate)}</div>}
        </motion.div>
      ))}
    </div>
  );
}

export { PriorityChip };
