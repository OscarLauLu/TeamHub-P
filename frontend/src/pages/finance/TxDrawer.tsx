import React, { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Camera, ChevronDown, FileText, Paperclip, Sparkles, Trash2, Upload, X, Eye } from 'lucide-react';
import { Button, Chip, Field, Input, Select, Spinner, Switch, Textarea, cx } from '../../ui/core';
import { Drawer, useConfirm, useToast } from '../../ui/overlay';
import { CategoryPicker, useCategories, useFinanceScope } from '../../ui/pickers';
import { ApiError, errMsg, get, patch, post, uploadFile } from '../../lib/api';
import { PAYMENT_LABEL, TX_STATUS, addDays, money, parseAmount, todayISO } from '../../lib/format';

type Pending = { key: string; file: File; progress: number; id?: string; error?: string; dupe?: any; meta: any; showMeta?: boolean; previewUrl?: string };

export default function TxDrawer({ type, txId, open, onClose, camera }: { type: 'EXPENSE' | 'INCOME'; txId?: string | null; open: boolean; onClose: () => void; camera?: boolean }) {
  const isExp = type === 'EXPENSE';
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const { scope, teamId, params } = useFinanceScope();
  const tx = useQuery({ queryKey: ['transaction', txId], queryFn: () => get(`/transactions/${txId}`), enabled: !!txId && open });
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => get('/accounts'), enabled: open });
  const cats = useCategories(type);
  const editing = !!txId;
  const cur = tx.data;
  const blank = () => ({ amount: '', currency: 'PEN', exchangeRate: '', date: todayISO(), categoryId: '', accountId: localStorage.getItem(`th:lastAccount:${scope}`) || '', paymentMethod: localStorage.getItem('th:lastPay') || 'CASH', vendor: '', vendorRuc: '', description: '', incomeSource: '', payer: '', repeat: false });
  const [f, setF] = useState<any>(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [suggested, setSuggested] = useState(false);
  const [needRate, setNeedRate] = useState(false);
  const [files, setFiles] = useState<Pending[]>([]);
  const [over, setOver] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setErrors({}); setFiles([]); setSuggested(false); setNeedRate(false);
    if (cur && editing) setF({ amount: String(cur.amount), currency: cur.currency, exchangeRate: cur.currency !== 'PEN' ? String(cur.exchangeRate) : '', date: cur.date, categoryId: cur.categoryId, accountId: cur.accountId || '', paymentMethod: cur.paymentMethod || 'CASH', vendor: cur.vendor || '', vendorRuc: cur.vendorRuc || '', description: cur.description || '', incomeSource: cur.incomeSource || '', payer: cur.payer || '', repeat: false });
    else if (!editing) setF(blank());
    if (camera) setTimeout(() => camRef.current?.click(), 400);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cur, editing]);

  // Tipo de cambio automático (USD)
  useEffect(() => {
    if (f.currency !== 'USD' || !open) { setNeedRate(false); return; }
    get('/exchange-rates', { date: f.date }).then((r) => { if (!f.exchangeRate) setF((x: any) => ({ ...x, exchangeRate: String(r.rate) })); setNeedRate(false); }).catch(() => setNeedRate(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.currency, f.date, open]);

  const set = (k: string, v: any) => { setF((x: any) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: '' })); if (k === 'categoryId') setSuggested(false); };
  const suggest = async () => {
    if (!isExp || f.categoryId || f.vendor.trim().length < 2) return;
    try { const s = await get('/categories/suggest', { vendor: f.vendor }); if (s.categoryId) { setF((x: any) => ({ ...x, categoryId: s.categoryId })); setSuggested(true); } } catch { /* */ }
  };

  const addFiles = (list: FileList | null) => {
    for (const file of Array.from(list || [])) {
      const key = `${file.name}-${file.size}-${Date.now()}`;
      const p: Pending = { key, file, progress: 0, meta: { docType: 'BOLETA', series: '', number: '', issuerRuc: f.vendorRuc || '', issueDate: f.date, total: f.amount || '' }, previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined };
      setFiles((x) => [...x, p]);
      upload(p, false);
    }
  };
  const upload = async (p: Pending, allowDuplicate: boolean) => {
    setFiles((x) => x.map((y) => (y.key === p.key ? { ...y, error: undefined, dupe: undefined, progress: 0 } : y)));
    try {
      const r = await uploadFile(p.file, { kind: 'RECEIPT', ...(params as any), allowDuplicate, onProgress: (pr) => setFiles((x) => x.map((y) => (y.key === p.key ? { ...y, progress: pr } : y))) });
      setFiles((x) => x.map((y) => (y.key === p.key ? { ...y, id: r.id, progress: 100 } : y)));
    } catch (e) {
      const ae = e as ApiError;
      setFiles((x) => x.map((y) => (y.key === p.key ? { ...y, error: ae.message, dupe: ae.code === 'DOC-003' ? ae.data : undefined } : y)));
    }
  };

  const save = async () => {
    const amount = parseAmount(f.amount);
    const e: Record<string, string> = {};
    if (!Number.isFinite(amount) || amount <= 0) e.amount = 'El monto debe ser mayor a 0.';
    if (!f.categoryId) e.categoryId = 'Elige una categoría.';
    if (f.date > addDays(todayISO(), 30)) e.date = 'Máximo 30 días en el futuro.';
    if (f.vendorRuc && !/^\d{11}$/.test(f.vendorRuc)) e.vendorRuc = 'El RUC tiene 11 dígitos.';
    if (f.currency === 'USD' && !(parseAmount(f.exchangeRate) > 0)) e.exchangeRate = 'Ingresa el tipo de cambio.';
    if (files.some((x) => !x.id && !x.error)) e.files = 'Espera a que terminen de cargarse las boletas.';
    setErrors(e);
    if (Object.values(e).some(Boolean)) { if (e.amount) amountRef.current?.focus(); return; }
    setSaving(true);
    try {
      const body: any = { ...params, amount, currency: f.currency, exchangeRate: f.currency === 'USD' ? parseAmount(f.exchangeRate) : undefined, date: f.date, categoryId: f.categoryId, accountId: f.accountId || undefined, description: f.description };
      if (isExp) Object.assign(body, { paymentMethod: f.paymentMethod, vendor: f.vendor || null, vendorRuc: f.vendorRuc || null });
      else Object.assign(body, { incomeSource: f.incomeSource || null, payer: f.payer || null });
      const ready = files.filter((x) => x.id);
      if (ready.length) body.receiptIds = [...(cur?.receiptIds || []), ...ready.map((x) => x.id)];
      if (f.repeat && !editing) body.repeat = 'MONTHLY';
      const path = isExp ? '/expenses' : '/incomes';
      const saved = editing ? await patch(`/transactions/${txId}`, { ...body, version: cur.version }) : await post(path, body);
      // Metadatos de cada comprobante + vínculo con el gasto
      for (const p of ready) {
        try { await post(`/receipts/${p.id}/complete`, { ...p.meta, total: p.meta.total ? parseAmount(String(p.meta.total)) : undefined, transactionId: saved.id, confirmDuplicate: true }); }
        catch (x) { toast.warning('No se pudieron guardar los datos del comprobante', { body: errMsg(x) }); }
      }
      if (f.accountId) localStorage.setItem(`th:lastAccount:${scope}`, f.accountId);
      if (isExp) localStorage.setItem('th:lastPay', f.paymentMethod);
      const cat = cats.data?.find((c: any) => c.id === f.categoryId);
      const b = saved.budget;
      toast.success(`${isExp ? 'Gasto' : 'Ingreso'} de ${money(amount, f.currency)}${cat ? ` en ${cat.parentName || cat.name}` : ''} ${editing ? 'actualizado' : 'registrado'}.`, {
        body: b && b.consumption !== null ? `${b.category}: ${Math.round(b.consumption * 100)} % del presupuesto` : saved.status === 'PENDING_SUPPORT' ? 'Falta sustento: adjunta la boleta (RN-08).' : saved.status === 'PENDING_REVIEW' ? 'Quedó pendiente de revisión del responsable financiero.' : undefined,
        action: !editing ? { label: 'Deshacer', onClick: async () => { await post(`/transactions/${saved.id}/void`, { reason: 'Deshecho por el usuario' }); qc.invalidateQueries({ queryKey: ['transactions'] }); toast.info('Registro anulado'); } } : undefined,
      });
      if (b && b.consumption >= 0.8) toast.warning(`${b.category} llegó al ${Math.round(b.consumption * 100)} % de tu presupuesto`);
      qc.invalidateQueries({ queryKey: ['transactions'] }); qc.invalidateQueries({ queryKey: ['finance-dashboard'] }); qc.invalidateQueries({ queryKey: ['receipts'] }); qc.invalidateQueries({ queryKey: ['budget'] }); qc.invalidateQueries({ queryKey: ['categories'] });
      onClose();
    } catch (err) {
      const x = err as ApiError;
      if (x.code === 'FIN-003') { setNeedRate(true); setErrors({ exchangeRate: x.message }); }
      else if (x.field) setErrors({ [x.field]: x.message });
      toast.error(errMsg(err));
    } finally { setSaving(false); }
  };

  const viewReceipt = async (id: string) => { const d = await get(`/receipts/${id}/preview-url`); window.open(d.url, '_blank'); };
  const acc = (accounts.data?.items || []).filter((a: any) => a.ownerScope === scope && (scope === 'PERSONAL' || a.ownerId === teamId) && a.active);
  const dirty = !!f.amount || files.length > 0;
  return (
    <Drawer open={open} onClose={onClose} dirty={dirty && !editing}
      title={editing ? `${isExp ? 'Gasto' : 'Ingreso'} ${cur?.code || ''}` : isExp ? 'Registrar gasto' : 'Registrar ingreso'}
      headerExtra={cur && <Chip tone={TX_STATUS[cur.status]?.tone}>{TX_STATUS[cur.status]?.label}</Chip>}
      footer={<>
        {isExp && !editing && <Switch checked={f.repeat} onChange={(v) => set('repeat', v)} label={<span className="small">Repetir cada mes</span>} />}
        {editing && cur?.status !== 'VOIDED' && <Button variant="danger-subtle" icon={<Trash2 size={15} />} onClick={async () => { const r = await confirm({ title: `¿Anular ${cur.code}?`, body: 'Seguirá visible en el historial como anulado.', danger: true, confirmLabel: 'Anular', reason: { label: 'Motivo', required: true } }); if (r) { try { await post(`/transactions/${txId}/void`, { reason: r.reason }); toast.success('Registro anulado'); qc.invalidateQueries({ queryKey: ['transactions'] }); onClose(); } catch (e) { toast.error(errMsg(e)); } } }}>Anular</Button>}
        <span className="grow" /><Button variant="subtle" onClick={onClose}>Cancelar</Button>
        <Button variant="primary" loading={saving} onClick={save} disabled={cur?.status === 'VOIDED'}>Guardar</Button></>}>
      {editing && tx.isLoading ? <div style={{ textAlign: 'center' }}><Spinner /></div> : (
        <div className="col gap-4" onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === 'Enter' && save()}>
          {scope === 'TEAM' && <div className="banner info small">Registro del equipo. {isExp && 'Los gastos sobre el umbral requieren boleta (RN-08).'}</div>}
          <Field label="Monto" required error={errors.amount}>{(id) => (
            <div className="input-group">
              <span className="input-icon" style={{ fontSize: 22, fontWeight: 700, color: 'var(--c-text-muted)' }}>{f.currency === 'USD' ? '$' : 'S/'}</span>
              <Input ref={amountRef} id={id} className="input-money" style={{ paddingLeft: f.currency === 'USD' ? 34 : 46, paddingRight: 90 }} inputMode="decimal" autoFocus={!editing && !camera} placeholder="0.00" value={f.amount}
                onChange={(e) => set('amount', e.target.value.replace(/[^\d.,]/g, ''))} onBlur={() => { const n = parseAmount(f.amount); if (Number.isFinite(n)) set('amount', n.toFixed(2)); }} invalid={!!errors.amount} />
              <Select className="input-suffix" style={{ width: 80, height: 34 }} value={f.currency} onChange={(e) => set('currency', e.target.value)} aria-label="Moneda"><option>PEN</option><option>USD</option></Select>
            </div>
          )}</Field>
          <AnimatePresence>{f.currency === 'USD' && (
            <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
              <Field label="Tipo de cambio (S/ por US$)" required error={errors.exchangeRate} hint={needRate ? 'No hay tipo de cambio registrado para la fecha; ingrésalo manualmente.' : parseAmount(f.amount) > 0 && parseAmount(f.exchangeRate) > 0 ? `Equivale a ${money(parseAmount(f.amount) * parseAmount(f.exchangeRate))}` : undefined}>
                {(id) => <Input id={id} inputMode="decimal" value={f.exchangeRate} onChange={(e) => set('exchangeRate', e.target.value)} invalid={!!errors.exchangeRate || needRate} placeholder="3.75" />}
              </Field>
            </motion.div>
          )}</AnimatePresence>
          <Field label={<>Categoría{suggested && <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="chip info sm" style={{ marginLeft: 6 }}><Sparkles size={11} /> Sugerida por el comercio</motion.span>}</>} required error={errors.categoryId}>
            {() => <CategoryPicker kind={type} value={f.categoryId} onChange={(v) => set('categoryId', v)} invalid={!!errors.categoryId} />}
          </Field>
          <div className="grid grid-2">
            <Field label="Fecha" required error={errors.date}>{(id) => (
              <div className="col gap-1"><Input id={id} type="date" value={f.date} onChange={(e) => set('date', e.target.value)} invalid={!!errors.date} />
                <div className="row">{[['Hoy', todayISO()], ['Ayer', addDays(todayISO(), -1)]].map(([l, d]) => <button key={l} type="button" className={cx('filter-chip', f.date === d && 'on')} style={{ height: 24, fontSize: 12 }} onClick={() => set('date', d)}>{l}</button>)}</div></div>
            )}</Field>
            <Field label="Cuenta">{(id) => <Select id={id} value={f.accountId} onChange={(e) => set('accountId', e.target.value)}><option value="">{scope === 'PERSONAL' ? 'Cuenta principal' : 'Sin cuenta'}</option>{acc.map((a: any) => <option key={a.id} value={a.id}>{a.name} ({a.currency})</option>)}</Select>}</Field>
          </div>
          {isExp ? (
            <>
              <Field label="Medio de pago">{() => (
                <div className="row wrap">{Object.entries(PAYMENT_LABEL).map(([k, l]) => <motion.button key={k} type="button" whileTap={{ scale: 0.92 }} className={cx('filter-chip', f.paymentMethod === k && 'on')} onClick={() => set('paymentMethod', k)}>{l}</motion.button>)}</div>
              )}</Field>
              <div className="grid grid-2">
                <Field label="Comercio">{(id) => <Input id={id} value={f.vendor} onChange={(e) => set('vendor', e.target.value)} onBlur={suggest} placeholder="Ej. Taxi Satelital" />}</Field>
                <Field label="RUC (opcional)" error={errors.vendorRuc}>{(id) => <Input id={id} inputMode="numeric" maxLength={11} value={f.vendorRuc} onChange={(e) => set('vendorRuc', e.target.value.replace(/\D/g, ''))} invalid={!!errors.vendorRuc} placeholder="20XXXXXXXXX" />}</Field>
              </div>
            </>
          ) : (
            <div className="grid grid-2">
              <Field label="Fuente">{(id) => <Select id={id} value={f.incomeSource} onChange={(e) => set('incomeSource', e.target.value)}><option value="">—</option>{['Sueldo', 'Honorarios', 'Reembolso', 'Bono', 'Venta', 'Otros'].map((s) => <option key={s}>{s}</option>)}</Select>}</Field>
              <Field label="Pagador">{(id) => <Input id={id} value={f.payer} onChange={(e) => set('payer', e.target.value)} placeholder="Opcional" />}</Field>
            </div>
          )}
          <Field label="Descripción">{(id) => <Textarea id={id} rows={2} value={f.description} onChange={(e) => set('description', e.target.value)} placeholder="Ej. Taxi aeropuerto" maxLength={250} />}</Field>

          {isExp && (
            <Field label="Boletas / comprobantes" error={errors.files}>{() => (
              <div className="col gap-2">
                {cur?.receiptIds?.length > 0 && <div className="row wrap">{cur.receiptIds.map((r: string, i: number) => <button key={r} type="button" className="filter-chip" onClick={() => viewReceipt(r)}><Eye size={13} /> Boleta {i + 1}</button>)}</div>}
                <label className={cx('dropzone', over && 'over')} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}>
                  <input type="file" hidden multiple accept="application/pdf,image/jpeg,image/png,image/heic,image/webp" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
                  <Upload size={22} /><div className="bold small mt-2">Arrastra la boleta o haz clic</div><div className="xs">PDF, JPG, PNG, HEIC · máx. 10 MB</div>
                </label>
                <input ref={camRef} type="file" hidden accept="image/*" capture="environment" onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
                <Button size="sm" icon={<Camera size={15} />} onClick={() => camRef.current?.click()}>Tomar foto de la boleta</Button>
                <AnimatePresence>{files.map((p) => (
                  <motion.div key={p.key} layout initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 20 }} className="card flat" style={{ padding: 10 }}>
                    <div className="row">
                      {p.previewUrl ? <img src={p.previewUrl} alt="" style={{ width: 40, height: 40, objectFit: 'cover', borderRadius: 6 }} /> : <FileText size={22} color="var(--c-accent)" />}
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="small bold ellipsis">{p.file.name}</div>
                        {p.error ? <div className="xs danger-text">{p.error}</div> : p.id ? <div className="xs success-text">Cargada ✓</div> : <div className="progress" style={{ marginTop: 4 }}><span style={{ width: `${p.progress}%`, background: 'var(--c-accent)' }} /></div>}
                      </div>
                      {p.dupe && <Button size="sm" onClick={() => upload(p, true)}>Subir de todos modos</Button>}
                      {p.id && <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Datos del comprobante" onClick={() => setFiles((x) => x.map((y) => y.key === p.key ? { ...y, showMeta: !y.showMeta } : y))}><ChevronDown size={16} style={{ transform: p.showMeta ? 'rotate(180deg)' : undefined, transition: 'transform .2s' }} /></button>}
                      <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Quitar" onClick={() => setFiles((x) => x.filter((y) => y.key !== p.key))}><X size={15} /></button>
                    </div>
                    <AnimatePresence>{p.showMeta && (
                      <motion.div className="grid grid-3 mt-3" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
                        {[['docType', 'Tipo', 'select'], ['series', 'Serie'], ['number', 'Número'], ['issuerRuc', 'RUC emisor'], ['issueDate', 'Fecha', 'date'], ['total', 'Total']].map(([k, l, t]) => (
                          <Field key={k} label={l}>{(id) => t === 'select' ? <Select id={id} value={p.meta[k]} onChange={(e) => setFiles((x) => x.map((y) => y.key === p.key ? { ...y, meta: { ...y.meta, [k]: e.target.value } } : y))}>{['BOLETA', 'FACTURA', 'RECIBO', 'TICKET', 'OTRO'].map((d) => <option key={d}>{d}</option>)}</Select>
                            : <Input id={id} type={t === 'date' ? 'date' : 'text'} value={p.meta[k]} onChange={(e) => setFiles((x) => x.map((y) => y.key === p.key ? { ...y, meta: { ...y.meta, [k]: e.target.value } } : y))} />}</Field>
                        ))}
                      </motion.div>
                    )}</AnimatePresence>
                  </motion.div>
                ))}</AnimatePresence>
              </div>
            )}</Field>
          )}
          <p className="kbd-hint"><Paperclip size={11} /> Ctrl + Enter para guardar</p>
        </div>
      )}
    </Drawer>
  );
}
