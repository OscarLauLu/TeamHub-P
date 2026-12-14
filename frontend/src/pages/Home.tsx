import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { AlertTriangle, ArrowRight, CalendarCheck2, CheckCircle2, CircleDollarSign, ListTodo, PiggyBank, Plus, Receipt, Sparkles, TrendingUp } from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { Button, Card, KpiCard, PriorityChip, SkeletonRows, Empty } from '../ui/core';
import { get, post } from '../lib/api';
import { money, relDay, todayISO } from '../lib/format';
import { QuickAdd, MyDayItem } from './productivity/Tasks';

export default function Home() {
  const { me } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const day = useQuery({ queryKey: ['my-day'], queryFn: () => get('/my-day') });
  const fin = useQuery({ queryKey: ['finance-dashboard', 'home'], queryFn: () => get('/dashboards/finance', { scope: 'PERSONAL', month: todayISO().slice(0, 7) }) });
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches';
  const g = day.data?.groups;
  const k = fin.data?.kpis;
  const firstName = (me?.fullName || '').split(' ')[0];
  const refresh = () => { qc.invalidateQueries({ queryKey: ['my-day'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); };
  return (
    <div className="page">
      <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="row between wrap mb-4">
        <div>
          <h1>{hello}, {firstName}<motion.span style={{ display: 'inline-block', marginLeft: 8, verticalAlign: 'middle', color: 'var(--c-warning)' }} animate={{ rotate: [0, 18, -8, 14, 0], scale: [1, 1.15, 1] }} transition={{ duration: 1.2, delay: 0.4 }}><Sparkles size={24} /></motion.span></h1>
          <p className="muted mt-2">{new Date().toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Lima' })} · esto es lo que necesita tu atención hoy.</p>
        </div>
        <div className="row wrap">
          <Button icon={<Plus size={16} />} onClick={() => nav('/productividad/actividades?nuevo=1')}>Actividad</Button>
          <Button icon={<Receipt size={16} />} onClick={() => nav('/finanzas/gastos?nuevo=1')}>Gasto</Button>
          <Button variant="primary" icon={<TrendingUp size={16} />} onClick={() => nav('/finanzas/ingresos?nuevo=1')}>Ingreso</Button>
        </div>
      </motion.div>

      <div className="grid grid-4 kpi-row mb-4">
        <KpiCard label="Vencidos" value={g ? g.overdue.length : null} loading={day.isLoading} icon={<AlertTriangle size={18} />} tone={g?.overdue.length ? 'danger' : 'success'} foot={g?.overdue.length ? 'Requieren atención' : 'Nada vencido'} onClick={() => nav('/productividad/pendientes')} accent={g?.overdue.length ? 'var(--c-danger)' : 'var(--c-success)'} />
        <KpiCard label="Para hoy" value={g ? g.today.filter((x: any) => x.status !== 'DONE').length : null} loading={day.isLoading} icon={<CalendarCheck2 size={18} />} foot={`${day.data?.completedToday ?? 0} completados hoy`} onClick={() => nav('/productividad/pendientes')} accent="var(--c-accent)" />
        <KpiCard label="Gastos del mes" value={k ? k.expense : null} loading={fin.isLoading} format={(n) => money(n)} icon={<CircleDollarSign size={18} />} tone="warning" delta={k && k.expensePrev ? k.expense - k.expensePrev : null} deltaLabel={k && k.expensePrev ? `${Math.round(((k.expense - k.expensePrev) / k.expensePrev) * 100)} % vs mes anterior` : ''} goodWhen="down" onClick={() => nav('/finanzas/dashboard')} />
        <KpiCard label="Presupuesto consumido" value={k?.budgetConsumptionPct ?? null} loading={fin.isLoading} format={(n) => `${Math.round(n)} %`} icon={<PiggyBank size={18} />} tone={(k?.budgetConsumptionPct || 0) >= 100 ? 'danger' : (k?.budgetConsumptionPct || 0) >= 80 ? 'warning' : 'success'} foot={k?.budgetCritical ? `${k.budgetCritical.name} al ${k.budgetCritical.pct} %` : 'Define tu presupuesto'} onClick={() => nav('/finanzas/presupuesto')} />
      </div>

      <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' }}>
        <Card title={<><ListTodo size={17} /> Mi día</>} actions={<Button size="sm" variant="subtle" onClick={() => nav('/productividad/pendientes')}>Ver todo <ArrowRight size={14} /></Button>}>
          <QuickAdd onCreated={refresh} />
          <div className="mt-3">
            {day.isLoading ? <SkeletonRows rows={4} /> : !g || ![...g.overdue, ...g.today].length ? (
              <Empty icon={<Sparkles size={28} />} title="Todo al día">No tienes pendientes vencidos ni para hoy. Agrega uno arriba con atajos como “mañana 5pm !alta”.</Empty>
            ) : (
              <div className="col">
                {[...g.overdue, ...g.today].slice(0, 8).map((it: any) => <MyDayItem key={`${it.kind}-${it.id}`} item={it} onChanged={refresh} overdue={g.overdue.includes(it)} />)}
              </div>
            )}
          </div>
        </Card>
        <div className="col gap-4">
          <Card title="Alertas">
            <div className="col gap-3">
              {k?.expensesWithoutReceipt > 0 && <div className="banner warn"><Receipt size={16} /><span className="grow">{k.expensesWithoutReceipt} gastos de este mes no tienen boleta.</span><button type="button" className="link" onClick={() => nav('/finanzas/gastos?boleta=falta')}>Ver</button></div>}
              {(k?.budgetConsumptionPct || 0) >= 80 && <div className="banner bad"><PiggyBank size={16} /><span className="grow">{k.budgetCritical?.name} llegó al {k.budgetCritical?.pct} % de tu presupuesto.</span></div>}
              {g?.overdue.length > 0 && <div className="banner bad"><AlertTriangle size={16} /><span className="grow">Tienes {g.overdue.length} elementos vencidos.</span></div>}
              {!k?.expensesWithoutReceipt && (k?.budgetConsumptionPct || 0) < 80 && !g?.overdue.length && <div className="banner ok"><CheckCircle2 size={16} /> Sin alertas. ¡Buen trabajo!</div>}
            </div>
          </Card>
          <Card title="Próximos 7 días">
            {day.isLoading ? <SkeletonRows rows={3} h={32} /> : !g?.upcoming.length ? <p className="muted small">Nada programado.</p> : (
              <div className="col">
                {g.upcoming.slice(0, 6).map((it: any) => (
                  <div key={`${it.kind}-${it.id}`} className="row between small" style={{ padding: '6px 0', borderBottom: '1px solid var(--c-border)' }}>
                    <span className="ellipsis grow">{it.code && <span className="faint">{it.code} · </span>}{it.title}</span>
                    <PriorityChip priority={it.priority} sm /><span className="muted" style={{ minWidth: 70, textAlign: 'right' }}>{relDay(it.date)}</span>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
