import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronLeft, ChevronRight, Clock, Play, Plus, Send, Square, Trash2, X } from 'lucide-react';
import { useAuth, useDirectory } from '../../auth/AuthContext';
import { Avatar, Button, Card, Chip, Empty, Field, Input, Segmented, Select, SkeletonRows } from '../../ui/core';
import { useConfirm, useToast } from '../../ui/overlay';
import { del, errMsg, get, post } from '../../lib/api';
import { addDays, dm, isoWeek, minutesToHuman, parseDuration, todayISO, weekStart } from '../../lib/format';
import { fmtElapsed, useTimer } from './ActivityDrawer';

const SHEET: Record<string, { label: string; tone: string }> = { OPEN: { label: 'Abierta', tone: 'neutral' }, SUBMITTED: { label: 'Enviada', tone: 'info' }, APPROVED: { label: 'Aprobada', tone: 'ok' }, REJECTED: { label: 'Rechazada', tone: 'bad' } };
const DOW = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];

export default function TimePage() {
  const { can, isAdmin } = useAuth();
  const [sp] = useSearchParams();
  const [view, setView] = useState(sp.get('vista') === 'equipo' && (isAdmin || can('productivity:time:approve')) ? 'team' : 'me');
  const [week, setWeek] = useState(isoWeek(todayISO()));
  const shift = (n: number) => setWeek(isoWeek(addDays(weekStart(week), n * 7)));
  const from = weekStart(week);
  return (
    <div>
      <div className="toolbar">
        {(isAdmin || can('productivity:time:approve')) && <Segmented id="time-view" value={view} onChange={setView} options={[{ value: 'me', label: 'Mi hoja' }, { value: 'team', label: 'Aprobación del equipo' }]} />}
        <Button iconOnly size="sm" icon={<ChevronLeft size={16} />} aria-label="Semana anterior" onClick={() => shift(-1)} />
        <motion.b key={week} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} style={{ minWidth: 190, textAlign: 'center' }}>Semana {week.split('-W')[1]} · {dm(from)} – {dm(addDays(from, 6))}</motion.b>
        <Button iconOnly size="sm" icon={<ChevronRight size={16} />} aria-label="Semana siguiente" onClick={() => shift(1)} disabled={week >= isoWeek(todayISO())} />
        {week !== isoWeek(todayISO()) && <Button size="sm" variant="subtle" onClick={() => setWeek(isoWeek(todayISO()))}>Esta semana</Button>}
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={view + week} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
          {view === 'me' ? <MySheet week={week} from={from} /> : <TeamSheets week={week} from={from} />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function MySheet({ week, from }: { week: string; from: string }) {
  const toast = useToast(); const confirm = useConfirm(); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['timesheet', week], queryFn: () => get('/timesheets/me', { week }) });
  const acts = useQuery({ queryKey: ['activities', 'mine-open'], queryFn: () => get('/activities', { status: 'PENDING,IN_PROGRESS,BLOCKED,DONE' }) });
  const { timer, elapsed, start, stop } = useTimer();
  const [f, setF] = useState({ activityId: '', duration: '', workDate: todayISO() > addDays(from, 6) ? addDays(from, 6) : todayISO(), note: '' });
  const [busy, setBusy] = useState(false);
  const locked = q.data && ['SUBMITTED', 'APPROVED'].includes(q.data.status);
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const rows = useMemo(() => {
    const m: Record<string, any> = {};
    for (const e of q.data?.entries || []) { const r = (m[e.activityId] ||= { id: e.activityId, code: e.activityCode, title: e.activityTitle, days: {}, total: 0 }); r.days[e.workDate] = (r.days[e.workDate] || 0) + e.minutes; r.total += e.minutes; }
    return Object.values(m);
  }, [q.data]);
  const dayTotal = (d: string) => (q.data?.entries || []).filter((e: any) => e.workDate === d).reduce((s: number, e: any) => s + e.minutes, 0);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['timesheet', week] }); qc.invalidateQueries({ queryKey: ['prod-dashboard'] }); };
  const minutes = parseDuration(f.duration);
  const add = async (m = minutes, source = 'MANUAL', activityId = f.activityId) => {
    setBusy(true);
    try { await post('/time-entries', { activityId, minutes: m, workDate: f.workDate, note: f.note, source }); toast.success(`${minutesToHuman(m)} registradas`); setF({ ...f, duration: '', note: '' }); refresh(); }
    catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const myActs = (acts.data?.items || []);
  return (
    <div className="col gap-4">
      {q.data?.status === 'REJECTED' && <div className="banner bad"><X size={16} /> Tu hoja fue rechazada: {q.data.comment}. Corrige y vuelve a enviarla.</div>}
      <AnimatePresence>{timer && (
        <motion.div className="banner info" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
          <span className="timer-pill"><span className="live" />{fmtElapsed(elapsed)}</span><span className="grow">Temporizador en <b>{timer.code}</b> · {timer.title}</span>
          <Button size="sm" variant="danger" icon={<Square size={13} />} onClick={() => { const m = Math.max(1, Math.round(elapsed / 60)); const id = timer.activityId; stop(); add(m, 'TIMER', id); }}>Detener y registrar</Button>
          <Button size="sm" variant="subtle" onClick={stop}>Descartar</Button>
        </motion.div>
      )}</AnimatePresence>
      <Card title={<><Clock size={17} /> Registrar tiempo</>} actions={q.data && <Chip tone={SHEET[q.data.status].tone}>{SHEET[q.data.status].label}</Chip>}>
        <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0,2fr) 1fr 1fr 2fr auto auto', alignItems: 'end' }}>
          <Field label="Actividad">{(id) => <Select id={id} value={f.activityId} onChange={(e) => setF({ ...f, activityId: e.target.value })}><option value="">Elige una actividad…</option>{myActs.map((a: any) => <option key={a.id} value={a.id}>{a.code} · {a.title}</option>)}</Select>}</Field>
          <Field label="Duración" error={f.duration && !Number.isFinite(minutes) ? '1h30, 90m, 1.5' : null}>{(id) => <Input id={id} value={f.duration} placeholder="1h30" onChange={(e) => setF({ ...f, duration: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && f.activityId && Number.isFinite(minutes) && add()} />}</Field>
          <Field label="Fecha">{(id) => <Input id={id} type="date" value={f.workDate} min={from} max={addDays(from, 6) < todayISO() ? addDays(from, 6) : todayISO()} onChange={(e) => setF({ ...f, workDate: e.target.value })} />}</Field>
          <Field label="Nota">{(id) => <Input id={id} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Opcional" />}</Field>
          <Button variant="primary" icon={<Plus size={15} />} disabled={locked || !f.activityId || !Number.isFinite(minutes) || minutes < 1} loading={busy} onClick={() => add()}>Registrar</Button>
          <Button icon={<Play size={14} />} disabled={!f.activityId || !!timer} onClick={() => { const a = myActs.find((x: any) => x.id === f.activityId); if (a) start(a); }} title="Iniciar temporizador">Temporizador</Button>
        </div>
      </Card>
      <Card title="Mi hoja semanal" actions={<>
        <span className="small muted">Total: <b className="num">{minutesToHuman(q.data?.totalMinutes || 0)}</b></span>
        <Button variant="primary" size="sm" icon={<Send size={14} />} disabled={!q.data || locked || !q.data.entries.length} onClick={async () => {
          if (!(await confirm({ title: `¿Enviar la semana ${week.split('-W')[1]} para aprobación?`, body: 'No podrás editarla hasta que tu líder la apruebe o rechace.', confirmLabel: 'Enviar' }))) return;
          try { await post(`/timesheets/me/${week}/submit`); toast.success('Hoja enviada al líder'); refresh(); } catch (e) { toast.error(errMsg(e)); }
        }}>Enviar para aprobación</Button></>}>
        {q.isLoading ? <SkeletonRows rows={4} /> : !rows.length ? <Empty icon={<Clock size={26} />} title="Sin registros esta semana">Registra tiempo arriba o desde cada actividad con el temporizador.</Empty> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Actividad</th>{days.map((d, i) => <th key={d} className="right" style={{ color: d === todayISO() ? 'var(--c-accent)' : undefined }}>{DOW[i]} {dm(d)}</th>)}<th className="right">Total</th></tr></thead>
              <tbody>
                {rows.map((r: any) => (
                  <motion.tr key={r.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                    <td><span className="faint xs">{r.code}</span> <span className="small bold">{r.title}</span></td>
                    {days.map((d) => <td key={d} className="right num small">{r.days[d] ? minutesToHuman(r.days[d]) : <span className="faint">·</span>}</td>)}
                    <td className="right num bold">{minutesToHuman(r.total)}</td>
                  </motion.tr>
                ))}
              </tbody>
              <tfoot><tr><td>Total del día</td>{days.map((d) => { const t = dayTotal(d); return <td key={d} className="right num" style={{ color: t > 600 ? 'var(--c-warning-ink)' : undefined }}>{t ? minutesToHuman(t) : '—'}</td>; })}<td className="right num">{minutesToHuman(q.data.totalMinutes)}</td></tr></tfoot>
            </table>
          </div>
        )}
        {!!q.data?.entries?.length && (
          <details className="mt-3"><summary className="small muted" style={{ cursor: 'pointer' }}>Ver registros individuales ({q.data.entries.length})</summary>
            <table className="table mt-2"><tbody>{q.data.entries.map((e: any) => (
              <tr key={e.id}><td className="small">{dm(e.workDate)}</td><td className="small">{e.activityCode} · {e.activityTitle}</td><td className="num small bold">{minutesToHuman(e.minutes)}</td><td className="small muted">{e.note}</td><td>{e.source === 'TIMER' && <Chip sm tone="info">Temporizador</Chip>}</td>
                <td className="right">{!locked && <button type="button" className="icon-btn" style={{ width: 28, height: 28 }} aria-label="Eliminar" onClick={async () => { try { await del(`/time-entries/${e.id}`); toast.success('Registro eliminado'); refresh(); } catch (x) { toast.error(errMsg(x)); } }}><Trash2 size={13} /></button>}</td></tr>
            ))}</tbody></table>
          </details>
        )}
      </Card>
    </div>
  );
}

function TeamSheets({ week, from }: { week: string; from: string }) {
  const dir = useDirectory(); const toast = useToast(); const confirm = useConfirm();
  const q = useQuery({ queryKey: ['timesheets-team', week], queryFn: () => get('/timesheets/team', { week }) });
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i));
  const decide = async (userId: string, action: 'approve' | 'reject') => {
    let comment;
    if (action === 'reject') { const r = await confirm({ title: `Rechazar la hoja de ${dir.name(userId)}`, reason: { label: 'Motivo del rechazo', required: true }, danger: true, confirmLabel: 'Rechazar' }); if (!r) return; comment = r.reason; }
    try { await post(`/timesheets/${userId}/${week}/${action}`, { comment }); toast.success(action === 'approve' ? 'Hoja aprobada' : 'Hoja rechazada'); q.refetch(); } catch (e) { toast.error(errMsg(e)); }
  };
  if (q.isLoading) return <SkeletonRows rows={5} />;
  if (!q.data?.items?.length) return <Empty icon={<Clock size={26} />} title="No hay integrantes en tus equipos" />;
  return (
    <Card className="pad-0">
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Persona</th>{days.map((d, i) => <th key={d} className="right">{DOW[i]}</th>)}<th className="right">Total</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {q.data.items.map((r: any, i: number) => (
              <motion.tr key={r.userId} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}>
                <td><span className="row"><Avatar name={dir.name(r.userId)} url={dir.byId[r.userId]?.avatarUrl} size="sm" /><span className="small bold">{dir.name(r.userId)}</span></span></td>
                {days.map((d) => <td key={d} className="right num small">{r.byDay?.[d] ? minutesToHuman(r.byDay[d]) : <span className="faint">·</span>}</td>)}
                <td className="right num bold">{minutesToHuman(r.minutes)}</td>
                <td><Chip sm tone={SHEET[r.status].tone}>{SHEET[r.status].label}</Chip>{r.comment && <div className="xs muted">{r.comment}</div>}</td>
                <td className="right" style={{ whiteSpace: 'nowrap' }}>
                  {r.status !== 'APPROVED' && r.minutes > 0 && <Button size="sm" variant="primary" icon={<Check size={14} />} onClick={() => decide(r.userId, 'approve')}>Aprobar</Button>}{' '}
                  {r.status === 'SUBMITTED' && <Button size="sm" variant="danger-subtle" onClick={() => decide(r.userId, 'reject')}>Rechazar</Button>}
                </td>
              </motion.tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
