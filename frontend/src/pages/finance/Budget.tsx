import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, PiggyBank, Save } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { Button, Card, Empty, Input, Progress, SkeletonRows } from '../../ui/core';
import { useToast } from '../../ui/overlay';
import { useFinanceScope } from '../../ui/pickers';
import { CatIcon } from '../../lib/icons';
import { errMsg, get, post, put } from '../../lib/api';
import { money, monthName, parseAmount, shiftMonth, todayISO } from '../../lib/format';

/** Presupuesto mensual por categoría con umbrales de alerta (UC-44/45/46). */
export default function Budget() {
  const { can, isAdmin } = useAuth();
  const toast = useToast();
  const qc = useQueryClient();
  const { scope, teamId, params } = useFinanceScope();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [y, m] = month.split('-').map(Number);
  const q = useQuery({ queryKey: ['budget', params, month], queryFn: () => get(`/budgets/${scope}/${y}/${m}`, scope === 'TEAM' ? { teamId } : {}) });
  const [lines, setLines] = useState<Record<string, { planned: string; th: string }>>({});
  const [income, setIncome] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const canEdit = scope === 'PERSONAL' || isAdmin || can('finance:budget:manage');
  useEffect(() => {
    if (!q.data) return;
    setLines(Object.fromEntries(q.data.lines.map((l: any) => [l.categoryId, { planned: l.planned === null ? '' : String(l.planned), th: (l.thresholds || [80, 100]).join(', ') }])));
    setIncome(q.data.expectedIncome ? String(q.data.expectedIncome) : '');
    setDirty(false);
  }, [q.data]);
  const totalPlanned = useMemo(() => Object.values(lines).reduce((s, l) => s + (parseAmount(l.planned) || 0), 0), [lines]);
  const totalSpent = q.data?.totalSpent || 0;
  const save = async () => {
    setSaving(true);
    try {
      await put(`/budgets/${scope}/${y}/${m}`, { teamId, expectedIncome: parseAmount(income) || null, lines: Object.entries(lines).filter(([, l]) => l.planned !== '').map(([categoryId, l]) => ({ categoryId, planned: parseAmount(l.planned), thresholds: l.th.split(',').map((x) => +x.trim()).filter((x) => x > 0) })) });
      toast.success('Presupuesto guardado', { body: `${monthName(month)} · total ${money(totalPlanned)}` });
      setDirty(false); qc.invalidateQueries({ queryKey: ['budget'] }); qc.invalidateQueries({ queryKey: ['finance-dashboard'] });
    } catch (e) { toast.error(errMsg(e)); } finally { setSaving(false); }
  };
  const copyPrev = async () => {
    try { const r = await post(`/budgets/${scope}/${y}/${m}/copy-previous`, { teamId }); toast.success(`${r.copied} categorías copiadas de ${monthName(shiftMonth(month, -1))}`); q.refetch(); }
    catch (e) { toast.error(errMsg(e)); }
  };
  const over = (parseAmount(income) || 0) > 0 && totalPlanned > parseAmount(income);
  return (
    <div>
      <div className="toolbar">
        <div className="row" style={{ gap: 4 }}>
          <Button iconOnly size="sm" icon={<ChevronLeft size={16} />} aria-label="Mes anterior" onClick={() => setMonth(shiftMonth(month, -1))} />
          <motion.b key={month} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} style={{ minWidth: 150, textAlign: 'center' }}>{monthName(month)}</motion.b>
          <Button iconOnly size="sm" icon={<ChevronRight size={16} />} aria-label="Mes siguiente" onClick={() => setMonth(shiftMonth(month, 1))} />
        </div>
        <span className="grow" />
        {canEdit && <Button icon={<Copy size={15} />} onClick={copyPrev}>Copiar mes anterior</Button>}
        {canEdit && <Button variant="primary" icon={<Save size={15} />} loading={saving} disabled={!dirty} onClick={save}>Guardar</Button>}
      </div>
      {!canEdit && <div className="banner info mb-3">Solo el responsable financiero define el presupuesto del equipo. Puedes consultarlo.</div>}
      <div className="grid grid-3 mb-4">
        <Card><div className="muted small">Total planificado</div><div style={{ fontSize: 26, fontWeight: 750 }} className="num">{money(totalPlanned)}</div></Card>
        <Card><div className="muted small">Gastado a la fecha</div><div style={{ fontSize: 26, fontWeight: 750 }} className="num">{money(totalSpent)}</div><div className="mt-2"><Progress value={totalPlanned ? (totalSpent / totalPlanned) * 100 : 0} tone={totalSpent > totalPlanned && totalPlanned ? 'bad' : totalSpent > 0.8 * totalPlanned && totalPlanned ? 'warn' : undefined} /></div></Card>
        <Card>
          <div className="muted small">Ingresos esperados</div>
          <Input value={income} onChange={(e) => { setIncome(e.target.value); setDirty(true); }} inputMode="decimal" disabled={!canEdit} style={{ fontSize: 20, fontWeight: 700, height: 42, marginTop: 4 }} aria-label="Ingresos esperados" />
          <AnimatePresence>{over && <motion.div className="xs warning-text row mt-2" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}><AlertTriangle size={13} /> Lo planificado supera los ingresos esperados.</motion.div>}</AnimatePresence>
        </Card>
      </div>
      <div className="card pad-0">
        {q.isLoading ? <div style={{ padding: 16 }}><SkeletonRows rows={8} /></div> : !q.data?.lines?.length ? <Empty icon={<PiggyBank size={28} />} title="Sin categorías de gasto" /> : (
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr><th>Categoría</th><th className="right">Mes anterior</th><th className="right">Promedio 3 meses</th><th style={{ width: 160 }}>Planificado (S/)</th><th style={{ width: 120 }}>Alertas (%)</th><th className="right">Gastado</th><th style={{ width: 200 }}>Consumo</th></tr></thead>
              <tbody>
                {q.data.lines.map((l: any, i: number) => {
                  const planned = parseAmount(lines[l.categoryId]?.planned || '');
                  const pct = planned > 0 ? Math.round((l.spent / planned) * 100) : null;
                  return (
                    <motion.tr key={l.categoryId} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.025 }}>
                      <td data-label="Categoría"><span className="cat-badge"><span className="cat-ico" style={{ background: l.color }}><CatIcon name={l.icon} size={14} /></span><b className="small">{l.name}</b></span></td>
                      <td data-label="Mes anterior" className="right num small muted">{money(l.prevSpent)}</td>
                      <td data-label="Promedio" className="right num small muted">{money(l.avg3)}{canEdit && l.avg3 > 0 && !lines[l.categoryId]?.planned && <button type="button" className="link xs" style={{ display: 'block', marginLeft: 'auto' }} onClick={() => { setLines({ ...lines, [l.categoryId]: { ...lines[l.categoryId], planned: String(Math.ceil(l.avg3 / 10) * 10) } }); setDirty(true); }}>usar</button>}</td>
                      <td data-label="Planificado"><Input inputMode="decimal" value={lines[l.categoryId]?.planned ?? ''} placeholder="—" disabled={!canEdit} onChange={(e) => { setLines({ ...lines, [l.categoryId]: { ...lines[l.categoryId], planned: e.target.value } }); setDirty(true); }} style={{ height: 34, textAlign: 'right' }} aria-label={`Planificado ${l.name}`} /></td>
                      <td data-label="Alertas"><Input value={lines[l.categoryId]?.th ?? '80, 100'} disabled={!canEdit || !lines[l.categoryId]?.planned} onChange={(e) => { setLines({ ...lines, [l.categoryId]: { ...lines[l.categoryId], th: e.target.value } }); setDirty(true); }} style={{ height: 34 }} aria-label={`Umbrales ${l.name}`} /></td>
                      <td data-label="Gastado" className="right num bold small">{money(l.spent)}</td>
                      <td data-label="Consumo">{pct === null ? <span className="xs faint">Sin presupuesto</span> : <div className="row"><div className="grow"><Progress value={pct} tone={pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : undefined} /></div><b className="num xs" style={{ width: 38, textAlign: 'right', color: pct >= 100 ? 'var(--c-danger)' : pct >= 80 ? 'var(--c-warning-ink)' : undefined }}>{pct}%</b></div>}</td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="kbd-hint mt-2">Te avisaremos (en la app y por correo) cuando una categoría alcance cada umbral. Los gastos en subcategorías suman a su categoría principal.</p>
    </div>
  );
}
