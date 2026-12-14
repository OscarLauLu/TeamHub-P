import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, ChevronLeft, ChevronRight, Download, FileDown, PiggyBank, Printer, Receipt, Scale, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { Button, Card, Chip, Empty, KpiCard, Progress, Select, Skeleton } from '../../ui/core';
import { Menu } from '../../ui/overlay';
import { Chart } from '../../ui/chart';
import { CategoryBadge, useFinanceScope } from '../../ui/pickers';
import { download, get } from '../../lib/api';
import { dmy, money, moneyShort, monthName, monthShort, shiftMonth, todayISO } from '../../lib/format';

export default function FinanceDashboard() {
  const nav = useNavigate();
  const { scope, params } = useFinanceScope();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [currency, setCurrency] = useState('ALL');
  const [accountId, setAccountId] = useState('');
  const [drillCat, setDrillCat] = useState<any>(null);
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get('/accounts') });
  const q = useQuery({ queryKey: ['finance-dashboard', params, month, currency, accountId], queryFn: () => get('/dashboards/finance', { ...params, month, currency, accountId }), placeholderData: (p) => p });
  const d = q.data; const k = d?.kpis;
  const ccy = currency === 'USD' ? 'USD' : 'PEN';
  const pctDelta = (a: number, b: number) => (b ? Math.round(((a - b) / b) * 100) : null);
  const goExpenses = (categoryId?: string) => nav(`/finanzas/gastos${categoryId ? `?cat=${categoryId}` : ''}`);

  const donut = useMemo(() => {
    const src = drillCat ? drillCat.children : d?.byCategory || [];
    const total = src.reduce((s: number, c: any) => s + Number(c.total), 0);
    return { total, src, option: {
      tooltip: { trigger: 'item', formatter: (p: any) => `${p.name}<br/><b>${money(p.value, ccy)}</b> (${p.percent}%)` },
      series: [{ type: 'pie', radius: ['56%', '82%'], center: ['50%', '50%'], itemStyle: { borderRadius: 6, borderColor: 'transparent', borderWidth: 2 }, label: { show: true, position: 'center', formatter: () => moneyShort(total, ccy), fontSize: 20, fontWeight: 700, color: 'inherit' }, emphasis: { scale: true, scaleSize: 8, label: { show: true } },
        data: src.map((c: any) => ({ name: c.name, value: Number(c.total), itemStyle: { color: c.color }, id: c.id })) }],
    } };
  }, [d, drillCat, ccy]);
  const trend = useMemo(() => ({
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, valueFormatter: (v: number) => money(v, ccy) }, legend: { top: 0, right: 0, data: ['Ingresos', 'Gastos'] }, grid: { left: 10, right: 10, top: 34, bottom: 26, containLabel: true },
    xAxis: { type: 'category', data: (d?.trend12 || []).map((t: any) => monthShort(t.month)) }, yAxis: { type: 'value', axisLabel: { formatter: (v: number) => moneyShort(v, ccy) } },
    series: [
      { name: 'Ingresos', type: 'bar', barGap: '10%', barMaxWidth: 18, itemStyle: { color: '#2E7D32', borderRadius: [4, 4, 0, 0] }, data: (d?.trend12 || []).map((t: any) => ({ value: t.income, itemStyle: t.month === month ? { color: '#1B5E20', borderRadius: [4, 4, 0, 0] } : undefined })) },
      { name: 'Gastos', type: 'bar', barMaxWidth: 18, itemStyle: { color: '#E57373', borderRadius: [4, 4, 0, 0] }, data: (d?.trend12 || []).map((t: any) => ({ value: t.expense, itemStyle: t.month === month ? { color: '#C62828', borderRadius: [4, 4, 0, 0] } : undefined })) },
    ],
  }), [d, month, ccy]);
  const acc = (accounts.data?.items || []).filter((a: any) => a.ownerScope === scope);

  return (
    <div>
      <div className="print-title"><h2>Dashboard de Finanzas — {monthName(month)}</h2></div>
      <div className="toolbar">
        <div className="row" style={{ gap: 4 }}>
          <Button iconOnly size="sm" icon={<ChevronLeft size={16} />} aria-label="Mes anterior" onClick={() => setMonth(shiftMonth(month, -1))} />
          <motion.b key={month} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} style={{ minWidth: 150, textAlign: 'center' }}>{monthName(month)}</motion.b>
          <Button iconOnly size="sm" icon={<ChevronRight size={16} />} aria-label="Mes siguiente" onClick={() => setMonth(shiftMonth(month, 1))} />
        </div>
        <Select value={currency} onChange={(e) => setCurrency(e.target.value)} aria-label="Moneda"><option value="ALL">Moneda: todas (en S/)</option><option value="PEN">Solo PEN</option><option value="USD">Solo USD</option></Select>
        <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} aria-label="Cuenta"><option value="">Cuenta: todas</option>{acc.map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
        {q.isFetching && <span className="spinner" style={{ width: 16, height: 16, color: 'var(--c-accent)' }} />}
        <span className="grow" />
        <Menu trigger={({ toggle }) => <Button variant="primary" icon={<Download size={15} />} onClick={toggle}>Exportar</Button>} items={[
          { label: 'Dashboard en PDF', icon: <Printer size={15} />, onClick: () => window.print() },
          { label: 'Movimientos del mes (Excel)', icon: <FileDown size={15} />, onClick: () => download('/exports/transactions.xlsx', { ...params, month }) },
        ]} />
      </div>

      <AnimatePresence>
        {(k?.pendingReview > 0 || k?.pendingSupport > 0) && (
          <motion.div className="row wrap mb-3" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            {k.pendingReview > 0 && <div className="banner info grow"><Receipt size={16} /><span className="grow">{k.pendingReview} gastos del equipo por revisar.</span><button type="button" className="link" onClick={() => nav('/finanzas/gastos?status=PENDING_REVIEW')}>Revisar</button></div>}
            {k.pendingSupport > 0 && <div className="banner warn grow"><Receipt size={16} /><span className="grow">{k.pendingSupport} gastos sobre el umbral sin sustento (RN-08).</span><button type="button" className="link" onClick={() => nav('/finanzas/gastos?status=PENDING_SUPPORT')}>Ver</button></div>}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-4 kpi-row mb-4">
        <KpiCard label="Ingresos del mes" value={k ? Number(k.income) : null} loading={!d} format={(n) => money(n, ccy)} icon={<TrendingUp size={18} />} tone="success" accent="var(--c-success)"
          delta={k ? k.income - k.incomePrev : null} deltaLabel={k ? (pctDelta(k.income, k.incomePrev) === null ? 'sin datos previos' : `${pctDelta(k.income, k.incomePrev)} % vs ${monthShort(shiftMonth(month, -1))}`) : ''} onClick={() => nav('/finanzas/ingresos')} />
        <KpiCard label="Gastos del mes" value={k ? Number(k.expense) : null} loading={!d} format={(n) => money(n, ccy)} icon={<TrendingDown size={18} />} tone="danger" accent="var(--c-danger)" goodWhen="down"
          delta={k ? k.expense - k.expensePrev : null} deltaLabel={k ? (pctDelta(k.expense, k.expensePrev) === null ? 'sin datos previos' : `${pctDelta(k.expense, k.expensePrev)} % vs ${monthShort(shiftMonth(month, -1))}`) : ''} onClick={() => goExpenses()} />
        <KpiCard label={scope === 'PERSONAL' ? 'Saldo · tasa de ahorro' : 'Saldo del mes'} value={k ? Number(k.balance) : null} loading={!d} format={(n) => money(n, ccy)} icon={<Scale size={18} />} tone={k && k.balance < 0 ? 'danger' : 'success'}
          foot={k?.savingsRate !== null && k?.savingsRate !== undefined ? `Ahorras el ${k.savingsRate} % de tus ingresos` : 'Ingresos − gastos'} accent={k && k.balance < 0 ? 'var(--c-danger)' : 'var(--c-success)'} />
        <KpiCard label="Presupuesto consumido" value={k?.budgetConsumptionPct ?? null} loading={!d} format={(n) => `${Math.round(n)} %`} icon={<PiggyBank size={18} />}
          tone={(k?.budgetConsumptionPct ?? 0) >= 100 ? 'danger' : (k?.budgetConsumptionPct ?? 0) >= 80 ? 'warning' : 'success'} accent={(k?.budgetConsumptionPct ?? 0) >= 100 ? 'var(--c-danger)' : (k?.budgetConsumptionPct ?? 0) >= 80 ? 'var(--c-warning)' : 'var(--c-success)'}
          foot={k?.budgetCritical ? `${k.budgetCritical.name} al ${k.budgetCritical.pct} % ⚠` : 'Define tu presupuesto →'} onClick={() => nav('/finanzas/presupuesto')} />
      </div>

      <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.5fr)' }}>
        <Card title={drillCat ? <><button type="button" className="icon-btn" style={{ width: 26, height: 26 }} aria-label="Volver" onClick={() => setDrillCat(null)}><ArrowLeft size={15} /></button>{drillCat.name}</> : 'Gasto por categoría'} sub={drillCat ? 'Subcategorías' : 'Clic para ver subcategorías'}>
          {!d ? <Skeleton h={250} /> : !donut.src.length ? <Empty icon={<Wallet size={26} />} title="Sin gastos este mes" /> : (
            <div className="grid adaptive" style={{ gridTemplateColumns: '1fr 1fr', alignItems: 'center', gap: 8 }}>
              <Chart ariaLabel="Gasto por categoría" option={donut.option} height={230} onClick={(p) => { const c = donut.src[p.dataIndex]; if (!drillCat && c?.children?.length > 1) setDrillCat(c); else goExpenses(drillCat ? c.id : c.id); }} table={{ head: ['Categoría', 'Monto'], rows: donut.src.map((c: any) => [c.name, money(c.total, ccy)]) }} />
              <div className="legend">
                {donut.src.map((c: any, i: number) => (
                  <motion.div key={c.id} className="legend-item" initial={{ opacity: 0, x: 8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.03 }} onClick={() => (!drillCat && c.children?.length > 1 ? setDrillCat(c) : goExpenses(c.id))}>
                    <span className="dot" style={{ background: c.color }} /><span className="grow ellipsis">{c.name}</span><span className="num muted">{Math.round((Number(c.total) / donut.total) * 100)}%</span>
                  </motion.div>
                ))}
              </div>
            </div>
          )}
        </Card>
        <Card title="Ingresos vs gastos — últimos 12 meses" sub="Clic en un mes para verlo">
          {!d ? <Skeleton h={250} /> : <Chart ariaLabel="Ingresos versus gastos por mes" option={trend} height={250} onClick={(p) => setMonth(d.trend12[p.dataIndex].month)} table={{ head: ['Mes', 'Ingresos', 'Gastos'], rows: d.trend12.map((t: any) => [monthName(t.month), money(t.income, ccy), money(t.expense, ccy)]) }} />}
        </Card>
        <Card title="Presupuesto vs real por categoría" actions={<Button size="sm" variant="subtle" onClick={() => nav('/finanzas/presupuesto')}>Editar</Button>}>
          {!d ? <Skeleton h={200} /> : !d.budgetVsActual.length ? <Empty icon={<PiggyBank size={26} />} title="Sin presupuesto definido" action={<Button variant="primary" size="sm" onClick={() => nav('/finanzas/presupuesto')}>Definir presupuesto</Button>}>Define cuánto planeas gastar por categoría y te avisaremos al 80 % y 100 %.</Empty> : (
            <div className="col gap-3">
              {d.budgetVsActual.map((b: any, i: number) => (
                <motion.div key={b.categoryId} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.04 }} style={{ cursor: 'pointer' }} onClick={() => goExpenses(b.categoryId)}>
                  <div className="row between small mb-2"><span className="row"><span className="dot" style={{ background: b.color }} /><b>{b.name}</b></span><span className="num">{money(b.spent)} <span className="faint">/ {money(b.planned)}</span> <b style={{ color: b.pct >= 100 ? 'var(--c-danger)' : b.pct >= 80 ? 'var(--c-warning-ink)' : 'var(--c-success)' }}>{b.pct} %</b></span></div>
                  <Progress value={b.pct} tone={b.pct >= 100 ? 'bad' : b.pct >= 80 ? 'warn' : undefined} />
                </motion.div>
              ))}
            </div>
          )}
        </Card>
        <Card title="Últimos gastos" actions={<Button size="sm" variant="subtle" onClick={() => goExpenses()}>Ver todos</Button>}>
          {!d ? <Skeleton h={200} /> : !d.latest.length ? <p className="muted small">Sin gastos.</p> : (
            <table className="table"><tbody>{d.latest.map((t: any, i: number) => (
              <motion.tr key={t.id} className="clickable" onClick={() => nav(`/finanzas/gastos?id=${t.id}`)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: i * 0.03 }}>
                <td className="small">{dmy(t.date)}</td><td><b className="small">{t.vendor || t.description || t.categoryName}</b></td><td className="desktop-only"><CategoryBadge name={t.categoryName} color={t.categoryColor} icon={t.categoryIcon} /></td>
                <td className="right num bold">{money(t.amount, t.currency)}</td>
                <td>{t.receiptStatus === 'WITH_RECEIPT' ? <Chip sm tone="ok">✓</Chip> : <Chip sm tone="bad">Falta boleta</Chip>}</td>
              </motion.tr>
            ))}</tbody></table>
          )}
        </Card>
        <Card title="Top 5 gastos del mes">
          {!d ? <Skeleton h={160} /> : !d.topExpenses.length ? <p className="muted small">Sin gastos.</p> : d.topExpenses.map((t: any, i: number) => (
            <div key={t.id} className="row" style={{ padding: '6px 0', borderBottom: '1px solid var(--c-border)', cursor: 'pointer' }} onClick={() => nav(`/finanzas/gastos?id=${t.id}`)}>
              <b className="faint" style={{ width: 18 }}>{i + 1}</b><span className="grow ellipsis small">{t.vendor || t.description || t.categoryName}</span><span className="dot" style={{ background: t.categoryColor }} /><b className="num small">{money(t.amount, t.currency)}</b>
            </div>
          ))}
        </Card>
        <Card title="Sustento de gastos" sub="% de gastos con boleta (meta ≥ 90 %)">
          {!d ? <Skeleton h={120} /> : (
            <div>
              <div className="row between"><span style={{ fontSize: 34, fontWeight: 750 }} className="num">{k.receiptCoveragePct === null ? '—' : `${Math.round(k.receiptCoveragePct)} %`}</span>{k.expensesWithoutReceipt > 0 && <Button size="sm" onClick={() => nav('/finanzas/gastos?boleta=falta')}>{k.expensesWithoutReceipt} sin boleta</Button>}</div>
              <div className="mt-3"><Progress value={k.receiptCoveragePct || 0} tone={(k.receiptCoveragePct || 0) < 70 ? 'bad' : (k.receiptCoveragePct || 0) < 90 ? 'warn' : undefined} /></div>
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
