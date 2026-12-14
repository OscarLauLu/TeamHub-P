import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, ExternalLink, FileText, ImageOff, Link2, Receipt, Search, Trash2, Unlink, Upload } from 'lucide-react';
import { Button, Card, Chip, Empty, Input, Select, Skeleton, Spinner, cx } from '../../ui/core';
import { Modal, useConfirm, useToast } from '../../ui/overlay';
import { CategoryBadge, useCategories, useFinanceScope } from '../../ui/pickers';
import { del, errMsg, get, post, uploadFile } from '../../lib/api';
import { useDebounced } from '../../lib/hooks';
import { dmy, money, monthName, shiftMonth, todayISO } from '../../lib/format';

/** Vista previa autenticada mediante URL firmada de 5 minutos. */
function Thumb({ r }: { r: any }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!r.mimeType.startsWith('image/') || r.mimeType.includes('heic')) return;
    let alive = true;
    get(`/receipts/${r.id}/preview-url`).then((d) => alive && setUrl(d.url)).catch(() => setFailed(true));
    return () => { alive = false; };
  }, [r.id, r.mimeType]);
  if (r.mimeType === 'application/pdf') return <div className="col" style={{ alignItems: 'center', gap: 4 }}><FileText size={34} color="var(--c-danger)" /><span className="xs">PDF</span></div>;
  if (failed || r.mimeType.includes('heic')) return <ImageOff size={28} />;
  return url ? <motion.img src={url} alt={r.fileName} initial={{ opacity: 0 }} animate={{ opacity: 1 }} /> : <Skeleton h="100%" />;
}

export default function Receipts() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const { params } = useFinanceScope();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const [f, setF] = useState({ categoryId: '', docType: '', ruc: '', number: '', q: '', linked: '' });
  const dq = useDebounced(f.q, 250); const druc = useDebounced(f.ruc, 300); const dnum = useDebounced(f.number, 300);
  const cats = useCategories('EXPENSE');
  const query = { ...params, month, categoryId: f.categoryId, docType: f.docType, ruc: druc, number: dnum, q: dq, linked: f.linked };
  const q = useInfiniteQuery({ queryKey: ['receipts', query], initialPageParam: '', queryFn: ({ pageParam }) => get('/receipts', { ...query, cursor: pageParam || undefined }), getNextPageParam: (l: any) => l.nextCursor || undefined });
  const items = q.data?.pages.flatMap((p: any) => p.items) || [];
  const missing = useQuery({ queryKey: ['transactions', 'missing-list', params, month], queryFn: () => get('/expenses', { ...params, month, hasReceipt: 'false', limit: 20 }) });
  const [preview, setPreview] = useState<any>(null);
  const [uploading, setUploading] = useState<{ name: string; p: number }[]>([]);
  const [over, setOver] = useState(false);
  const upload = async (files: FileList | null) => {
    for (const file of Array.from(files || [])) {
      setUploading((u) => [...u, { name: file.name, p: 0 }]);
      try { await uploadFile(file, { kind: 'RECEIPT', ...(params as any), onProgress: (p) => setUploading((u) => u.map((x) => (x.name === file.name ? { ...x, p } : x))) }); toast.success('Boleta cargada', { body: `${file.name} · vincúlala a un gasto desde la vista previa.` }); }
      catch (e) { toast.error(errMsg(e), { body: file.name }); }
      setUploading((u) => u.filter((x) => x.name !== file.name));
    }
    qc.invalidateQueries({ queryKey: ['receipts'] });
  };
  const missingN = missing.data?.total || 0;
  return (
    <div onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={(e) => { if (e.currentTarget === e.target) setOver(false); }} onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files); }}>
      <div className="toolbar">
        <div className="row" style={{ gap: 4 }}>
          <Button iconOnly size="sm" icon={<span>‹</span>} aria-label="Mes anterior" onClick={() => setMonth(shiftMonth(month, -1))} />
          <b style={{ minWidth: 140, textAlign: 'center' }}>{monthName(month)}</b>
          <Button iconOnly size="sm" icon={<span>›</span>} aria-label="Mes siguiente" onClick={() => setMonth(shiftMonth(month, 1))} />
        </div>
        <div className="input-group" style={{ minWidth: 180 }}><span className="input-icon"><Search size={15} /></span><Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Comercio, archivo, código" style={{ height: 34 }} aria-label="Buscar" /></div>
        <Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })} aria-label="Categoría"><option value="">Categoría: todas</option>{(cats.data || []).filter((c: any) => !c.parentId).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Select value={f.docType} onChange={(e) => setF({ ...f, docType: e.target.value })} aria-label="Tipo"><option value="">Tipo: todos</option>{['BOLETA', 'FACTURA', 'RECIBO', 'TICKET', 'OTRO'].map((d) => <option key={d}>{d}</option>)}</Select>
        <Input value={f.ruc} onChange={(e) => setF({ ...f, ruc: e.target.value.replace(/\D/g, '') })} placeholder="RUC" style={{ width: 120 }} aria-label="RUC" />
        <Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} placeholder="Serie-número" style={{ width: 130 }} aria-label="Número" />
        <Select value={f.linked} onChange={(e) => setF({ ...f, linked: e.target.value })} aria-label="Vínculo"><option value="">Todas</option><option value="false">Sin vincular</option></Select>
        <span className="grow" />
        <label className="btn btn-primary" style={{ cursor: 'pointer' }}><Upload size={16} /><span>Subir boletas</span><input type="file" hidden multiple accept="application/pdf,image/*" onChange={(e) => { upload(e.target.files); e.target.value = ''; }} /></label>
      </div>
      <AnimatePresence>
        {missingN > 0 && (
          <motion.div className="banner warn mb-3" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <Receipt size={16} /><span className="grow">{missingN} {missingN === 1 ? 'gasto' : 'gastos'} de este mes no {missingN === 1 ? 'tiene' : 'tienen'} boleta adjunta.</span>
            <button type="button" className="link" onClick={() => nav('/finanzas/gastos?boleta=falta')}>Ver gastos sin boleta →</button>
          </motion.div>
        )}
        {over && <motion.div className="dropzone over mb-3" initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}><Upload size={24} /><div className="bold mt-2">Suelta para subir</div></motion.div>}
      </AnimatePresence>
      {uploading.map((u) => <div key={u.name} className="upload-item mb-2"><Upload size={15} /><span className="grow small ellipsis">{u.name}</span><div style={{ width: 160 }}><div className="progress"><span style={{ width: `${u.p}%`, background: 'var(--c-accent)' }} /></div></div></div>)}
      {q.isLoading ? <div className="grid grid-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} h={230} r={8} />)}</div> : !items.length ? (
        <Empty icon={<Receipt size={28} />} title="Sin boletas en este periodo">Arrastra tus comprobantes aquí o adjúntalos al registrar un gasto. Se aceptan PDF, JPG, PNG y HEIC.</Empty>
      ) : (
        <motion.div className="grid grid-4" layout>
          <AnimatePresence>
            {items.map((r: any, i: number) => (
              <motion.div key={r.id} layout initial={{ opacity: 0, y: 12, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }} transition={{ delay: Math.min(i, 12) * 0.03 }}>
                <div className="card pad-0 receipt-card clickable" onClick={() => setPreview(r)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setPreview(r)}>
                  <div className="receipt-thumb"><Thumb r={r} />{r.scanStatus === 'QUARANTINED' && <span className="chip bad" style={{ position: 'absolute', top: 8, left: 8 }}>Cuarentena</span>}</div>
                  <div style={{ padding: 12 }}>
                    <div className="row between"><b className="small ellipsis">{r.transaction?.vendor || r.vendorName || r.transaction?.description || r.fileName}</b><b className="num small">{r.transaction ? money(r.transaction.amountPen) : r.total ? money(r.total) : ''}</b></div>
                    <div className="row between xs muted mt-2"><span>{dmy(r.transaction?.date || r.issueDate || r.createdAt?.slice(0, 10))}{r.series && ` · ${r.series}-${r.number}`}</span>{r.transaction ? <span className="chip ok sm">{r.transaction.code}</span> : <span className="chip warn sm">Sin vincular</span>}</div>
                    {r.transaction?.categoryName && <div className="mt-2"><CategoryBadge name={r.transaction.categoryName} color={r.transaction.categoryColor} /></div>}
                  </div>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </motion.div>
      )}
      {q.hasNextPage && <div className="mt-4" style={{ textAlign: 'center' }}><Button loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Cargar más</Button></div>}
      <PreviewModal r={preview} onClose={() => setPreview(null)} missing={missing.data?.items || []} onChanged={() => { qc.invalidateQueries({ queryKey: ['receipts'] }); qc.invalidateQueries({ queryKey: ['transactions'] }); }} confirm={confirm} toast={toast} />
    </div>
  );
}

function PreviewModal({ r, onClose, missing, onChanged, confirm, toast }: any) {
  const [url, setUrl] = useState<string | null>(null);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setUrl(null); setLink(''); if (r && r.scanStatus !== 'QUARANTINED') get(`/receipts/${r.id}/preview-url`).then((d) => setUrl(d.url)).catch(() => {}); }, [r]);
  const dl = async () => { const d = await get(`/receipts/${r.id}/download-url`); const a = document.createElement('a'); a.href = d.url; a.click(); };
  return (
    <Modal open={!!r} lg onClose={onClose} title={r?.fileName} footer={r && <>
      <Button variant="danger-subtle" icon={<Trash2 size={15} />} onClick={async () => { if (await confirm({ title: '¿Eliminar esta boleta?', body: r.transaction ? `Se desvinculará del gasto ${r.transaction.code}.` : undefined, danger: true, confirmLabel: 'Eliminar' })) { await del(`/receipts/${r.id}`); toast.success('Boleta eliminada'); onChanged(); onClose(); } }}>Eliminar</Button>
      <span className="grow" />
      {r.transaction && <Button icon={<Unlink size={15} />} onClick={async () => { await post(`/receipts/${r.id}/unlink`); toast.success('Boleta desvinculada'); onChanged(); onClose(); }}>Desvincular</Button>}
      <Button icon={<Download size={15} />} onClick={dl}>Descargar</Button></>}>
      {r && (
        <div className="grid adaptive" style={{ gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}>
          <div className="card flat pad-0" style={{ minHeight: 360, display: 'grid', placeItems: 'center', background: 'var(--c-surface-3)', overflow: 'hidden' }}>
            {r.scanStatus === 'QUARANTINED' ? <div className="banner bad">Archivo bloqueado por el antivirus.</div> : !url ? <Spinner /> : r.mimeType === 'application/pdf' ? <iframe title="Vista previa" src={url} style={{ width: '100%', height: 460, border: 0 }} sandbox="" /> : <motion.img src={url} alt={r.fileName} initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} style={{ maxWidth: '100%', maxHeight: 460 }} />}
          </div>
          <div className="col gap-3 small">
            {[['Tipo', r.docType], ['Serie-número', r.series ? `${r.series}-${r.number}` : null], ['RUC emisor', r.issuerRuc], ['Fecha de emisión', dmy(r.issueDate)], ['Total', r.total ? money(r.total) : null], ['IGV', r.igv ? money(r.igv) : null], ['Tamaño', `${Math.round(r.sizeBytes / 1024)} KB`], ['Antivirus', r.scanStatus === 'CLEAN' ? 'Limpio ✓' : r.scanStatus]].map(([l, v]) => (
              <div key={l as string} className="row between"><span className="muted">{l}</span><b>{v || '—'}</b></div>
            ))}
            <hr className="divider" />
            {r.transaction ? (
              <Card className="flat"><div className="row between"><b>Gasto {r.transaction.code}</b><Chip sm tone="ok">Vinculada</Chip></div><div className="mt-2">{r.transaction.vendor || r.transaction.description}</div><div className="row between mt-2"><span className="muted">{dmy(r.transaction.date)}</span><b className="num">{money(r.transaction.amountPen)}</b></div>
                <a className="row mt-3" href={`/finanzas/gastos?id=${r.transactionId}`}><ExternalLink size={14} />Abrir gasto</a></Card>
            ) : (
              <div className="col gap-2"><b>Vincular a un gasto</b>
                <Select value={link} onChange={(e) => setLink(e.target.value)} aria-label="Gasto"><option value="">Gastos del mes sin boleta…</option>{missing.map((t: any) => <option key={t.id} value={t.id}>{dmy(t.date)} · {t.vendor || t.description || t.categoryName} · {money(t.amount, t.currency)}</option>)}</Select>
                <Button variant="primary" icon={<Link2 size={15} />} disabled={!link} loading={busy} onClick={async () => { setBusy(true); try { await post(`/receipts/${r.id}/link`, { transactionId: link }); toast.success('Boleta vinculada al gasto'); onChanged(); onClose(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Vincular</Button>
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
