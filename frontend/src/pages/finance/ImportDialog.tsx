import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, FileSpreadsheet, Upload } from 'lucide-react';
import { Button, Field, Select, Switch, cx } from '../../ui/core';
import { Modal, useToast } from '../../ui/overlay';
import { useFinanceScope } from '../../ui/pickers';
import { api, errMsg, post } from '../../lib/api';

const FIELDS: [string, string, boolean][] = [['date', 'Fecha', true], ['amount', 'Monto', true], ['description', 'Descripción', false], ['category', 'Categoría', false], ['vendor', 'Comercio', false], ['type', 'Tipo (ingreso/gasto)', false], ['currency', 'Moneda', false]];

/** Importación de movimientos CSV/Excel con mapeo de columnas y vista previa (UC-38). */
export default function ImportDialog({ open, onClose, type }: { open: boolean; onClose: () => void; type: 'EXPENSE' | 'INCOME' }) {
  const toast = useToast();
  const { params } = useFinanceScope();
  const [step, setStep] = useState(0);
  const [imp, setImp] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, number | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [sign, setSign] = useState(false);
  const reset = () => { setStep(0); setImp(null); setMapping({}); setResult(null); };
  const onFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData(); fd.append('file', file); Object.entries(params).forEach(([k, v]) => fd.append(k, String(v)));
      const d = await api('/imports', { method: 'POST', body: fd });
      setImp(d); setMapping(d.suggestedMapping); setStep(1);
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true);
    try { const r = await post(`/imports/${imp.id}/confirm`, { mapping, txType: type, signDeterminesType: sign }); setResult(r); setStep(2); toast.success(`${r.created} movimientos importados`); }
    catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} lg onClose={() => { reset(); onClose(); }} title="Importar movimientos"
      footer={step === 1 ? <><Button variant="subtle" onClick={reset}>Atrás</Button><Button variant="primary" loading={busy} disabled={mapping.date === undefined || mapping.amount === undefined} onClick={confirm}>Importar {imp?.total} filas</Button></> : step === 2 ? <Button variant="primary" onClick={() => { reset(); onClose(); }}>Listo</Button> : undefined}>
      <div className="row mb-4">{['Archivo', 'Mapeo y vista previa', 'Resultado'].map((s, i) => (
        <div key={s} className="row" style={{ gap: 6 }}><motion.span animate={{ background: i <= step ? 'var(--c-primary)' : 'var(--c-surface-3)', color: i <= step ? '#fff' : 'var(--c-text-muted)' }} style={{ width: 24, height: 24, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700 }}>{i + 1}</motion.span><span className={cx('small', i === step && 'bold')}>{s}</span>{i < 2 && <span style={{ width: 24, height: 2, background: 'var(--c-border)' }} />}</div>
      ))}</div>
      <AnimatePresence mode="wait">
        {step === 0 && (
          <motion.label key="s0" className={cx('dropzone', over && 'over')} style={{ padding: 40, display: 'block' }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); onFile(e.dataTransfer.files[0]); }}>
            <input type="file" hidden accept=".csv,.xlsx,.txt" onChange={(e) => onFile(e.target.files?.[0])} />
            {busy ? <span className="spinner" /> : <FileSpreadsheet size={34} />}
            <div className="bold mt-3">Arrastra un archivo CSV o Excel (.xlsx)</div>
            <div className="small mt-2">Primera fila con encabezados. Fechas dd/mm/aaaa o aaaa-mm-dd. Montos “1,234.50” o “1.234,50”. Máx. 2 000 filas.</div>
          </motion.label>
        )}
        {step === 1 && imp && (
          <motion.div key="s1" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
            <div className="grid grid-4">
              {FIELDS.map(([k, l, req]) => (
                <Field key={k} label={l} required={req}>{(id) => (
                  <Select id={id} value={mapping[k] ?? ''} onChange={(e) => setMapping({ ...mapping, [k]: e.target.value === '' ? undefined : +e.target.value })} invalid={req && mapping[k] === undefined}>
                    <option value="">— no importar —</option>{imp.headers.map((h: string, i: number) => <option key={i} value={i}>{h}</option>)}
                  </Select>
                )}</Field>
              ))}
            </div>
            <div className="mt-3"><Switch checked={sign} onChange={setSign} label={<span className="small">El signo define el tipo (negativo = gasto, positivo = ingreso)</span>} /></div>
            <div className="table-wrap mt-4" style={{ maxHeight: 260 }}>
              <table className="table"><thead><tr>{imp.headers.map((h: string, i: number) => { const m = Object.entries(mapping).find(([, v]) => v === i)?.[0]; return <th key={i} style={{ color: m ? 'var(--c-accent)' : undefined }}>{h}{m && <div className="xs">→ {FIELDS.find((x) => x[0] === m)?.[1]}</div>}</th>; })}</tr></thead>
                <tbody>{imp.preview.map((r: string[], i: number) => <tr key={i}>{imp.headers.map((_: any, j: number) => <td key={j} className="small" style={{ opacity: Object.values(mapping).includes(j) ? 1 : 0.5 }}>{r[j]}</td>)}</tr>)}</tbody></table>
            </div>
            <p className="xs muted mt-2">Vista previa de las primeras 10 de {imp.total} filas. Las categorías se emparejan por nombre; si no coinciden se usa “Otros”.</p>
          </motion.div>
        )}
        {step === 2 && result && (
          <motion.div key="s2" initial={{ opacity: 0, scale: 0.97 }} animate={{ opacity: 1, scale: 1 }} style={{ textAlign: 'center' }}>
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 400, damping: 14 }}><CheckCircle2 size={52} color="var(--c-success)" /></motion.div>
            <h3 className="mt-3">{result.created} movimientos importados</h3>
            {result.errors.length > 0 && (
              <div className="mt-4" style={{ textAlign: 'left' }}><div className="banner warn mb-2"><Upload size={15} />{result.errors.length} filas con errores no se importaron:</div>
                <table className="table"><tbody>{result.errors.slice(0, 20).map((e: any) => <tr key={e.row}><td className="small">Fila {e.row}</td><td className="small danger-text">{e.message}</td></tr>)}</tbody></table></div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </Modal>
  );
}
