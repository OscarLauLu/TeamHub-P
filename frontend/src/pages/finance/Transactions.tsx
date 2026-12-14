import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronLeft, ChevronRight, Download, FileDown, FileUp, MoreVertical, Paperclip, Plus, Receipt, RotateCcw, Search, Tags, TrendingUp, X, CircleSlash } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { Button, Checkbox, Chip, Empty, Input, Select, SkeletonRows, cx } from '../../ui/core';
import { Menu, Modal, useConfirm, useToast } from '../../ui/overlay';
import { CategoryBadge, useCategories, useFinanceScope } from '../../ui/pickers';
import { download, errMsg, get, post } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { PAYMENT_LABEL, TX_STATUS, dmy, money, monthName, shiftMonth, todayISO } from '../../lib/format';
import TxDrawer from './TxDrawer';
import ImportDialog from './ImportDialog';

export default function Transactions({ type }: { type: 'EXPENSE' | 'INCOME' }) {
  const isExp = type === 'EXPENSE';
  const [sp, setSp] = useSearchParams();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const { can, isAdmin } = useAuth();
  const { scope, teamId, params } = useFinanceScope();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [f, setF] = useState({ categoryId: sp.get('cat') || '', paymentMethod: '', hasReceipt: sp.get('boleta') === 'falta' ? 'false' : '', status: sp.get('status') || '', q: '', includeVoided: false });
  const dq = useDebounced(f.q, 250);
  const [sel, setSel] = useState<string[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const cats = useCategories(type);
  const parents = (cats.data || []).filter((c: any) => !c.parentId);
  const query = { ...params, month: f.hasReceipt === 'false' && sp.get('boleta') ? undefined : month, categoryId: f.categoryId, paymentMethod: f.paymentMethod, hasReceipt: f.hasReceipt, status: f.status, q: dq, includeVoided: f.includeVoided || undefined };
  const q = useInfiniteQuery({
    queryKey: ['transactions', type, query], initialPageParam: '',
    queryFn: ({ pageParam }) => get(isExp ? '/expenses' : '/incomes', { ...query, limit: 50, cursor: pageParam || undefined }),
    getNextPageParam: (last: any) => last.nextCursor || undefined,
  });
  const items = useMemo(() => q.data?.pages.flatMap((p: any) => p.items) || [], [q.data]);
  const total = q.data?.pages[0]?.sumPen || 0;
  const count = q.data?.pages[0]?.total || 0;
  const missing = useInfiniteQuery({ queryKey: ['transactions', 'missing', params, month], initialPageParam: '', enabled: isExp, queryFn: () => get('/expenses', { ...params, month, hasReceipt: 'false', limit: 1 }), getNextPageParam: () => undefined });
  const missingCount = missing.data?.pages[0]?.total || 0;
  const openId = sp.get('id');
  const creating = sp.get('nuevo') === '1';
  const close = () => { const n = new URLSearchParams(sp); n.delete('id'); n.delete('nuevo'); n.delete('camara'); setSp(n, { replace: true }); };
  const teamWrite = scope === 'TEAM' && (isAdmin || can('finance:team:write'));
  useEffect(() => setSel([]), [type, month, scope, teamId]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['transactions'] }); qc.invalidateQueries({ queryKey: ['finance-dashboard'] }); };

  const voidTx = async (t: any) => {
    const r = await confirm({ title: `¿Anular ${t.code}?`, body: 'Seguirá visible en el historial como anulado (RN-09).', danger: true, confirmLabel: 'Anular', reason: { label: 'Motivo', required: true } });
    if (!r) return;
    try { await post(`/transactions/${t.id}/void`, { reason: r.reason }); toast.success(`${t.code} anulado`, { action: { label: 'Deshacer', onClick: async () => { await post(`/transactions/${t.id}/restore`); refresh(); } } }); refresh(); } catch (e) { toast.error(errMsg(e)); }
  };
  const approve = async (t: any) => { try { await post(`/transactions/${t.id}/approve`); toast.success(`${t.code} aprobado`); refresh(); } catch (e) { toast.error(errMsg(e)); } };

  return (
    <div>
      <div className="toolbar">
        <div className="row" style={{ gap: 4 }}>
          <Button iconOnly size="sm" icon={<ChevronLeft size={16} />} aria-label="Mes anterior" onClick={() => setMonth(shiftMonth(month, -1))} />
          <motion.b key={month} initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} style={{ minWidth: 140, textAlign: 'center' }}>{monthName(month)}</motion.b>
          <Button iconOnly size="sm" icon={<ChevronRight size={16} />} aria-label="Mes siguiente" onClick={() => setMonth(shiftMonth(month, 1))} />
        </div>
        <div className="input-group" style={{ minWidth: 200 }}><span className="input-icon"><Search size={15} /></span><Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Buscar descripción, comercio, código" style={{ height: 34 }} aria-label="Buscar" /></div>
        <Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })} aria-label="Categoría"><option value="">Categoría: todas</option>{parents.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        {isExp && <Select value={f.paymentMethod} onChange={(e) => setF({ ...f, paymentMethod: e.target.value })} aria-label="Medio de pago"><option value="">Medio: todos</option>{Object.entries(PAYMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}
        {isExp && <Select value={f.hasReceipt} onChange={(e) => setF({ ...f, hasReceipt: e.target.value })} aria-label="Boleta"><option value="">Boleta: todas</option><option value="true">Con boleta</option><option value="false">Sin boleta</option></Select>}
        {scope === 'TEAM' && <Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Estado"><option value="">Estado: todos</option><option value="PENDING_REVIEW">Por revisar</option><option value="PENDING_SUPPORT">Falta sustento</option><option value="CONFIRMED">Confirmados</option></Select>}
        <button type="button" className={cx('filter-chip', f.includeVoided && 'on')} onClick={() => setF({ ...f, includeVoided: !f.includeVoided })}><CircleSlash size={14} />Anulados</button>
        <span className="grow" />
        <Menu trigger={({ toggle }) => <Button variant="subtle" icon={<Download size={15} />} onClick={toggle}>Exportar</Button>} items={[
          { label: 'Excel (.xlsx)', icon: <FileDown size={15} />, onClick: () => download(`/exports/${isExp ? 'expenses' : 'incomes'}.xlsx`, { ...params, month }) },
          { label: 'CSV', icon: <FileDown size={15} />, onClick: () => download(`/exports/${isExp ? 'expenses' : 'incomes'}.csv`, { ...params, month }) },
        ]} />
        {(scope === 'PERSONAL' || teamWrite) && <Button variant="subtle" icon={<FileUp size={15} />} onClick={() => setImportOpen(true)}>Importar</Button>}
        <Button variant="primary" icon={<Plus size={16} />} onClick={() => setSp({ ...Object.fromEntries(sp), nuevo: '1' })}>Registrar {isExp ? 'gasto' : 'ingreso'}</Button>
      </div>

      <AnimatePresence>
        {isExp && missingCount > 0 && f.hasReceipt !== 'false' && (
          <motion.div className="banner warn mb-3" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <Receipt size={16} /><span className="grow">{missingCount} {missingCount === 1 ? 'gasto' : 'gastos'} de {monthName(month).toLowerCase()} no {missingCount === 1 ? 'tiene' : 'tienen'} boleta.</span>
            <button type="button" className="link" onClick={() => setF({ ...f, hasReceipt: 'false' })}>Ver gastos sin boleta</button>
          </motion.div>
        )}
        {sel.length > 0 && (
          <motion.div className="banner info mb-3" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
            <Check size={16} /><span className="grow"><b>{sel.length}</b> seleccionados</span>
            {isExp && <Button size="sm" icon={<Tags size={14} />} onClick={() => setBulkOpen(true)}>Recategorizar</Button>}
            <Button size="sm" variant="subtle" onClick={() => setSel([])}>Quitar selección</Button>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="card pad-0">
        {q.isLoading ? <div style={{ padding: 16 }}><SkeletonRows rows={7} /></div> : !items.length ? (
          <Empty icon={isExp ? <Receipt size={28} /> : <TrendingUp size={28} />} title={isExp ? 'No registraste gastos este mes' : 'Sin ingresos este mes'} action={<Button variant="primary" icon={<Plus size={16} />} onClick={() => setSp({ nuevo: '1' })}>Registrar {isExp ? 'gasto' : 'ingreso'}</Button>}>
            {isExp ? '¿Empezamos? Registrar un gasto toma menos de 30 segundos.' : 'Registra tus ingresos para ver tu saldo y tasa de ahorro.'}
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table responsive">
              <thead><tr>
                <th className="cell-check"><Checkbox checked={sel.length > 0 && sel.length === items.filter((t: any) => t.status !== 'VOIDED').length} onChange={(v) => setSel(v ? items.filter((t: any) => t.status !== 'VOIDED').map((t: any) => t.id) : [])} ariaLabel="Seleccionar todo" /></th>
                <th>Fecha</th><th>Descripción</th><th>Categoría</th>{isExp ? <th>Medio</th> : <th>Fuente</th>}<th className="right">Monto</th>{isExp && <th>Boleta</th>}<th>Estado</th><th />
              </tr></thead>
              <tbody>
                <AnimatePresence initial={false}>
                  {items.map((t: any, i: number) => (
                    <motion.tr key={t.id} layout="position" className={cx('clickable', sel.includes(t.id) && 'selected', t.status === 'VOIDED' && 'voided')} onClick={() => setSp({ ...Object.fromEntries(sp), id: t.id })}
                      initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ delay: Math.min(i, 15) * 0.015 }}>
                      <td className="cell-check" onClick={(e) => e.stopPropagation()}>{t.status !== 'VOIDED' && <Checkbox checked={sel.includes(t.id)} onChange={(v) => setSel(v ? [...sel, t.id] : sel.filter((x) => x !== t.id))} ariaLabel={`Seleccionar ${t.code}`} />}</td>
                      <td data-label="Fecha" className="small">{dmy(t.date)}</td>
                      <td data-label="Descripción"><b className="small">{t.vendor || t.description || t.categoryName}</b>{t.vendor && t.description && <div className="xs muted">{t.description}</div>}<div className="xs faint">{t.code}{t.recurringId && ' · ↻ recurrente'}</div></td>
                      <td data-label="Categoría"><CategoryBadge name={t.categoryName} color={t.parentCategoryColor} icon={t.categoryIcon} /></td>
                      <td data-label={isExp ? 'Medio' : 'Fuente'} className="small">{isExp ? PAYMENT_LABEL[t.paymentMethod] || '—' : t.incomeSource || '—'}</td>
                      <td data-label="Monto" className="right num bold" style={{ color: isExp ? undefined : 'var(--c-success)' }}>{money(t.amount, t.currency)}{t.currency !== 'PEN' && <div className="xs muted">{money(t.amountPen)}</div>}</td>
                      {isExp && <td data-label="Boleta">{t.receiptStatus === 'WITH_RECEIPT' ? <Chip sm tone="ok"><Paperclip size={11} />{t.receiptIds.length}</Chip> : t.status !== 'VOIDED' ? <button type="button" className="chip bad sm clickable" style={{ border: 0 }} onClick={(e) => { e.stopPropagation(); setSp({ id: t.id }); }}>Falta</button> : null}</td>}
                      <td data-label="Estado"><Chip sm tone={TX_STATUS[t.status]?.tone}>{TX_STATUS[t.status]?.label}</Chip></td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <Menu trigger={({ toggle }) => <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Acciones" onClick={toggle}><MoreVertical size={16} /></button>} items={[
                          { label: 'Editar', onClick: () => setSp({ id: t.id }) },
                          ...(t.status === 'PENDING_REVIEW' && teamWrite ? [{ label: 'Aprobar', icon: <Check size={15} />, onClick: () => approve(t) }] : []),
                          ...(t.status === 'VOIDED' ? [{ label: 'Restaurar', icon: <RotateCcw size={15} />, onClick: async () => { try { await post(`/transactions/${t.id}/restore`); refresh(); } catch (e) { toast.error(errMsg(e)); } } }] : [{ label: 'Anular…', icon: <X size={15} />, danger: true, onClick: () => voidTx(t) }]),
                        ]} />
                      </td>
                    </motion.tr>
                  ))}
                </AnimatePresence>
              </tbody>
              <tfoot><tr><td /><td colSpan={4}>{items.length} de {count} registros</td><td className="right num">Total: {money(total)}</td><td colSpan={isExp ? 3 : 2} /></tr></tfoot>
            </table>
          </div>
        )}
        {q.hasNextPage && <div style={{ padding: 12, textAlign: 'center' }}><Button loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Cargar más</Button></div>}
      </div>

      <TxDrawer type={type} open={creating || !!openId} txId={openId} onClose={close} camera={sp.get('camara') === '1'} />
      <ImportDialog open={importOpen} onClose={() => { setImportOpen(false); refresh(); }} type={type} />
      <BulkRecategorize open={bulkOpen} ids={sel} onClose={(done) => { setBulkOpen(false); if (done) { setSel([]); refresh(); } }} />
    </div>
  );
}

function BulkRecategorize({ open, ids, onClose }: { open: boolean; ids: string[]; onClose: (done?: boolean) => void }) {
  const cats = useCategories('EXPENSE'); const toast = useToast();
  const [cat, setCat] = useState(''); const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onClose={() => onClose()} title={`Recategorizar ${ids.length} gastos`} footer={<><Button variant="subtle" onClick={() => onClose()}>Cancelar</Button>
      <Button variant="primary" loading={busy} disabled={!cat} onClick={async () => { setBusy(true); try { const r = await post('/expenses/bulk-recategorize', { ids, categoryId: cat }); toast.success(`${r.updated} gastos recategorizados`); onClose(true); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Aplicar</Button></>}>
      <Select value={cat} onChange={(e) => setCat(e.target.value)} aria-label="Nueva categoría"><option value="">Elige la nueva categoría…</option>
        {(cats.data || []).map((c: any) => <option key={c.id} value={c.id}>{c.parentName ? `   ${c.parentName} › ${c.name}` : c.name}</option>)}</Select>
    </Modal>
  );
}
