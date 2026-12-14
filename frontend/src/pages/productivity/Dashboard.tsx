import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Download, FileDown, Gauge, Inbox, Printer, Users } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { Avatar, Button, Card, Empty, Field, Input, KpiCard, PriorityChip, Select, Skeleton, StatusChip } from '../../ui/core';
import { Menu } from '../../ui/overlay';
import { Chart } from '../../ui/chart';
import { TeamSelect, UserSelect } from '../../ui/pickers';
import { download, get } from '../../lib/api';
import { useSessionState } from '../../lib/hooks';
import { STATUS_LABEL, addDays, dm, dmy, relDay, todayISO } from '../../lib/format';

const ST_COLOR: Record<string, string> = { DONE: '#2E7D32', IN_PROGRESS: '#2E75B6', BLOCKED: '#F9A825', PENDING: '#A9B6C3', CANCELLED: '#D0D7DE' };
function range(preset: string) {
  const t = todayISO();
  const dow = (new Date(t + 'T12:00:00Z').getUTCDay() + 6) % 7;
  if (preset === 'week') return { from: addDays(t, -dow), to: t };
  if (preset === 'last30') return { from: addDays(t, -29), to: t };
  if (preset === 'prevMonth') { const d = new Date(t.slice(0, 7) + '-01T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); const f = d.toISOString().slice(0, 10); return { from: f, to: addDays(t.slice(0, 7) + '-01', -1) }; }
  if (preset === 'quarter') return { from: addDays(t, -89), to: t };
  return { from: `${t.slice(0, 7)}-01`, to: t };
}

export default function ProductivityDashboard() {
  const { me, can, isAdmin } = useAuth();
  const nav = useNavigate();
  const teamView = isAdmin || can('dashboard:productivity:team');
  const [f, setF] = useSessionState('prod-dash', { preset: 'month', from: '', to: '', teamId: me?.preferences?.defaultTeamId || '', userId: '', projectId: '', type: '' });
  const r = f.preset === 'custom' ? { from: f.from || range('month').from, to: f.to || todayISO() } : range(f.preset);
  const params = { ...r, teamId: f.teamId, userId: teamView ? f.userId : '', projectId: f.projectId, type: f.type };
  const q = useQuery({ queryKey: ['prod-dashboard', params], queryFn: () => get('/dashboards/productivity', params), placeholderData: (p) => p });
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get('/projects') });
  const d = q.data;
  const k = d?.kpis;
  const drill = (extra: Record<string, string>) => nav(`/productividad/actividades?${new URLSearchParams({ ...(f.teamId ? { teamId: f.teamId } : {}), ...(params.userId ? { ownerId: params.userId } : {}), ...extra })}`);

  const donut = useMemo(() => {
    const data = Object.entries(d?.byStatus || {}).filter(([s]) => s !== 'CANCELLED').map(([s, n]) => ({ name: STATUS_LABEL[s], value: n, itemStyle: { color: ST_COLOR[s] }, status: s }));
    const total = data.reduce((a, x: any) => a + x.value, 0);
    return { total, data, option: { tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' }, legend: { orient: 'vertical', right: 0, top: 'middle' },
      series: [{ type: 'pie', radius: ['55%', '80%'], center: ['35%', '50%'], avoidLabelOverlap: true, itemStyle: { borderColor: 'transparent', borderWidth: 2, borderRadius: 6 }, label: { show: true, position: 'center', formatter: () => `${total}`, fontSize: 26, fontWeight: 700, color: 'inherit' }, emphasis: { scale: true, scaleSize: 8 }, data }] } };
  }, [d]);
  const hours = useMemo(() => ({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } }, legend: { top: 0, right: 0, data: ['Reales', 'Estimadas'] }, grid: { left: 10, right: 10, top: 36, bottom: 30, containLabel: true },
    xAxis: { type: 'category', data: (d?.hoursByPerson || []).map((h: any) => h.name?.split(' ')[0]) }, yAxis: { type: 'value', name: 'h' },
    series: [
      { name: 'Reales', type: 'bar', barGap: '8%', barMaxWidth: 26, itemStyle: { color: '#2E75B6', borderRadius: [5, 5, 0, 0] }, data: (d?.hoursByPerson || []).map((h: any) => ({ value: h.actualHours, itemStyle: h.deviationPct !== null && Math.abs(h.deviationPct) > 20 ? { color: '#E67E22', borderRadius: [5, 5, 0, 0] } : undefined })) },
      { name: 'Estimadas', type: 'bar', barMaxWidth: 26, itemStyle: { color: '#BDD7EE', borderRadius: [5, 5, 0, 0] }, data: (d?.hoursByPerson || []).map((h: any) => h.estimatedHours) },
    ],
  }), [d]);
  const trend = useMemo(() => ({
    tooltip: { trigger: 'axis' }, grid: { left: 30, right: 10, top: 20, bottom: 26 }, legend: { top: 0, right: 0, data: ['Completadas', 'A tiempo'] },
    xAxis: { type: 'category', boundaryGap: false, data: (d?.weeklyTrend || []).map((w: any) => dm(w.week)) }, yAxis: { type: 'value', minInterval: 1 },
    series: [
      { name: 'Completadas', type: 'line', smooth: true, symbolSize: 7, lineStyle: { width: 3, color: '#2E75B6' }, itemStyle: { color: '#2E75B6' }, areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(46,117,182,.28)' }, { offset: 1, color: 'rgba(46,117,182,0)' }] } }, data: (d?.weeklyTrend || []).map((w: any) => w.completed) },
      { name: 'A tiempo', type: 'line', smooth: true, symbol: 'none', lineStyle: { width: 2, type: 'dashed', color: '#2E7D32' }, data: (d?.weeklyTrend || []).map((w: any) => w.onTime) },
    ],
  }), [d]);
  const workload = useMemo(() => ({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } }, grid: { left: 10, right: 20, top: 10, bottom: 20, containLabel: true },
    xAxis: { type: 'value', minInterval: 1 }, yAxis: { type: 'category', inverse: true, data: (d?.workload || []).map((w: any) => w.name) },
    series: [
      { name: 'Abiertas', type: 'bar', stack: 'a', barMaxWidth: 18, itemStyle: { color: '#2E75B6' }, data: (d?.workload || []).map((w: any) => w.open - w.overdue) },
      { name: 'Vencidas', type: 'bar', stack: 'a', barMaxWidth: 18, itemStyle: { color: '#C62828', borderRadius: [0, 4, 4, 0] }, data: (d?.workload || []).map((w: any) => w.overdue) },
    ],
  }), [d]);
  const heat = useMemo(() => {
    const data = (d?.heatmap || []).map((h: any) => [h.hour, h.dow - 1, h.n]);
    const max = Math.max(1, ...data.map((x: any) => x[2]));
    return { tooltip: { position: 'top', formatter: (p: any) => `${['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'][p.value[1]]} ${p.value[0]}:00 — ${p.value[2]} completadas` }, grid: { left: 40, right: 10, top: 6, bottom: 40 },
      xAxis: { type: 'category', data: Array.from({ length: 24 }, (_, i) => `${i}`), splitArea: { show: true } }, yAxis: { type: 'category', data: ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'] },
      visualMap: { min: 0, max, calculable: false, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 80, inRange: { color: ['#EAF1F8', '#2E75B6', '#1F4E79'] }, textStyle: { fontSize: 10 } },
      series: [{ type: 'heatmap', data, label: { show: false }, emphasis: { itemStyle: { shadowBlur: 6 } } }] };
  }, [d]);
  const delta = (a?: number | null, b?: number | null) => (a === null || a === undefined || b === null || b === undefined ? null : a - b);

  return (
    <div>
      <div className="print-title"><h2>Dashboard de Productividad</h2><p>{dmy(r.from)} – {dmy(r.to)}</p></div>
      <div className="toolbar">
        <Select value={f.preset} onChange={(e) => setF({ ...f, preset: e.target.value })} aria-label="Periodo"><option value="week">Esta semana</option><option value="month">Este mes</option><option value="prevMonth">Mes anterior</option><option value="last30">Últimos 30 días</option><option value="quarter">Últimos 90 días</option><option value="custom">Personalizado…</option></Select>
        {f.preset === 'custom' && <><Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="Desde" /><Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="Hasta" /></>}
        <TeamSelect value={f.teamId} onChange={(v) => setF({ ...f, teamId: v, userId: '' })} allowAll className="select" />
        {teamView ? <UserSelect teamId={f.teamId || undefined} value={f.userId} onChange={(v) => setF({ ...f, userId: v })} placeholder="Persona: todas" /> : <span className="chip outline">Vista personal</span>}
        <Select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })} aria-label="Proyecto"><option value="">Proyecto: todos</option>{projects.data?.items?.filter((p: any) => !f.teamId || p.teamId === f.teamId).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        <Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="Tipo"><option value="">Tipo: todos</option><option value="ON_DEMAND">A demanda</option><option value="RECURRENT">Recurrentes</option></Select>
        {q.isFetching && <span className="spinner" style={{ width: 16, height: 16, color: 'var(--c-accent)' }} />}
        <span className="grow" />
        <Menu trigger={({ toggle }) => <Button variant="primary" icon={<Download size={15} />} onClick={toggle}>Exportar</Button>} items={[
          { label: 'Dashboard en PDF', icon: <Printer size={15} />, onClick: () => window.print() },
          { label: 'Actividades (Excel)', icon: <FileDown size={15} />, onClick: () => download('/exports/activities.xlsx', { teamId: f.teamId }) },
          { label: 'Vencidas (Excel)', icon: <FileDown size={15} />, onClick: () => download('/exports/overdue.xlsx', { teamId: f.teamId, userId: params.userId }) },
          { label: 'Registro de tiempo (CSV)', icon: <FileDown size={15} />, onClick: () => download('/exports/time.csv', { ...r, teamId: f.teamId, userId: params.userId }) },
        ]} />
      </div>

      <div className="grid grid-4 kpi-row mb-4">
        <KpiCard label="Cumplimiento a tiempo" value={k?.onTimePct ?? null} loading={!d} format={(n) => `${Math.round(n)} %`} icon={<Gauge size={18} />} accent="var(--c-accent)"
          delta={delta(k?.onTimePct, k?.onTimePctPrev)} deltaLabel={k?.onTimePctPrev !== null && k?.onTimePctPrev !== undefined ? `${(k.onTimePct - k.onTimePctPrev).toFixed(0)} pp vs periodo anterior` : ''} onClick={() => drill({ estado: 'DONE' })} />
        <KpiCard label="Completadas" value={k?.completed ?? null} loading={!d} icon={<CheckCircle2 size={18} />} tone="success" accent="var(--c-success)"
          delta={delta(k?.completed, k?.completedPrev)} deltaLabel={k?.completedPrev ? `${Math.round(((k.completed - k.completedPrev) / k.completedPrev) * 100)} % vs periodo anterior` : 'sin datos previos'} onClick={() => drill({ estado: 'DONE' })} />
        <KpiCard label="Pendientes abiertos" value={k?.openPending ?? null} loading={!d} icon={<Inbox size={18} />} foot="Actividades + pendientes (7 días)" onClick={() => drill({})} />
        <KpiCard label="Vencidas" value={k?.overdue ?? null} loading={!d} icon={<AlertTriangle size={18} />} tone={k?.overdue ? 'danger' : 'success'} accent={k?.overdue ? 'var(--c-danger)' : 'var(--c-success)'} foot={k?.overdue ? 'Requiere atención — clic para ver' : 'Nada vencido'} onClick={() => drill({ vencidas: '1' })} />
      </div>

      <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.6fr)' }}>
        <Card title="Actividades por estado" sub="Clic en un segmento para abrir el tablero">
          {!d ? <Skeleton h={240} /> : donut.total === 0 ? <Empty icon={<Inbox size={26} />} title="Sin actividades en el periodo" /> :
            <Chart ariaLabel="Actividades por estado" option={donut.option} height={240} onClick={() => drill({ estado: '1' })} table={{ head: ['Estado', 'Cantidad'], rows: donut.data.map((x: any) => [x.name, x.value]) }} />}
        </Card>
        <Card title="Horas registradas vs estimadas por persona" sub="Naranja: desvío mayor a 20 %">
          {!d ? <Skeleton h={240} /> : !d.hoursByPerson.length ? <Empty icon={<Users size={26} />} title="Sin tiempo registrado">Registra tiempo desde cada actividad.</Empty> :
            <Chart ariaLabel="Horas por persona" option={hours} height={240} onClick={() => nav('/productividad/tiempo')} table={{ head: ['Persona', 'Reales (h)', 'Estimadas (h)', 'Desvío'], rows: d.hoursByPerson.map((h: any) => [h.name, h.actualHours, h.estimatedHours, h.deviationPct === null ? '—' : `${h.deviationPct} %`]) }} />}
        </Card>
        <Card title="Tendencia semanal">
          {!d ? <Skeleton h={220} /> : <Chart ariaLabel="Tendencia semanal de completadas" option={trend} height={220} table={{ head: ['Semana', 'Completadas', 'A tiempo'], rows: d.weeklyTrend.map((w: any) => [dmy(w.week), w.completed, w.onTime]) }} />}
        </Card>
        <Card title="Próximos vencimientos" sub="Abiertas con fecha en los próximos 7 días">
          {!d ? <Skeleton h={220} /> : !d.upcoming.length ? <Empty icon={<CheckCircle2 size={26} />} title="Sin vencimientos próximos" /> : (
            <table className="table"><tbody>
              {d.upcoming.map((u: any, i: number) => (
                <motion.tr key={u.id} className="clickable" onClick={() => drill({})} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.03 }}>
                  <td><span className="faint xs">{u.code}</span> <b className="small">{u.title}</b></td>
                  <td><span className="row"><Avatar name={u.ownerName} size="sm" /><span className="small desktop-only">{u.ownerName?.split(' ')[0]}</span></span></td>
                  <td><PriorityChip priority={u.priority} sm /></td>
                  <td className={u.due < todayISO() ? 'danger-text bold small' : u.due === todayISO() ? 'warning-text bold small' : 'small'}>{relDay(u.due)}</td>
                </motion.tr>
              ))}
            </tbody></table>
          )}
        </Card>
        {teamView && !params.userId && (
          <Card title="Carga por persona" sub="Abiertas y vencidas · clic para filtrar">
            {!d ? <Skeleton h={220} /> : !d.workload.length ? <p className="muted small">Sin carga abierta.</p> :
              <Chart ariaLabel="Carga por persona" option={workload} height={Math.max(160, d.workload.length * 34)} onClick={(p) => { const w = d.workload[p.dataIndex]; if (w) setF({ ...f, userId: w.userId }); }} table={{ head: ['Persona', 'Abiertas', 'Vencidas', 'Horas semana'], rows: d.workload.map((w: any) => [w.name, w.open, w.overdue, w.weekHours]) }} />}
          </Card>
        )}
        <Card title="Mapa de calor de completadas" sub="Día de la semana × hora">
          {!d ? <Skeleton h={220} /> : <Chart ariaLabel="Mapa de calor" option={heat} height={230} />}
        </Card>
      </div>
    </div>
  );
}
