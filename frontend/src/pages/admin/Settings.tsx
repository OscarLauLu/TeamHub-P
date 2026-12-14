import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Save } from 'lucide-react';
import { Button, Card, Field, Input, Select, SkeletonRows, Switch } from '../../ui/core';
import { useToast } from '../../ui/overlay';
import { errMsg, get, put } from '../../lib/api';

/** Parámetros de la organización (UC-11). */
export default function AdminSettings() {
  const qc = useQueryClient(); const toast = useToast();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => get('/settings') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get('/roles') });
  const [s, setS] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) setS({ ...q.data, budgetAlertThresholds: q.data.budgetAlertThresholds.join(', ') }); }, [q.data]);
  if (!s) return <SkeletonRows rows={8} />;
  const set = (k: string, v: any) => setS({ ...s, [k]: v });
  const num = (k: string, label: string, hint?: string, suffix?: string) => (
    <Field label={label} hint={hint}>{(id) => <div className="row"><Input id={id} type="number" value={s[k]} onChange={(e) => set(k, e.target.value)} style={{ maxWidth: 140 }} />{suffix && <span className="small muted">{suffix}</span>}</div>}</Field>
  );
  const save = async () => {
    setBusy(true);
    try { await put('/settings', { ...s, budgetAlertThresholds: String(s.budgetAlertThresholds).split(',').map((x: string) => +x.trim()).filter(Boolean) }); toast.success('Parámetros guardados'); qc.invalidateQueries({ queryKey: ['settings'] }); }
    catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <div className="col gap-4">
      <div className="toolbar"><span className="grow" /><Button variant="primary" icon={<Save size={15} />} loading={busy} onClick={save}>Guardar parámetros</Button></div>
      <div className="grid grid-2">
        <Card title="Organización">
          <div className="col gap-4">
            <Field label="Nombre de la organización">{(id) => <Input id={id} value={s.orgName} onChange={(e) => set('orgName', e.target.value)} />}</Field>
            <div className="grid grid-2">
              <Field label="Moneda base">{(id) => <Select id={id} value={s.baseCurrency} onChange={(e) => set('baseCurrency', e.target.value)}><option value="PEN">PEN (S/)</option></Select>}</Field>
              <Field label="Zona horaria">{(id) => <Select id={id} value={s.timezone} onChange={(e) => set('timezone', e.target.value)}><option>America/Lima</option></Select>}</Field>
            </div>
          </div>
        </Card>
        <Card title="Seguridad">
          <div className="col gap-4">
            {num('idleTimeoutMinutes', 'Cierre por inactividad', 'RF-004', 'minutos')}
            {num('passwordMaxAgeDays', 'Vigencia de contraseña', '0 = sin vencimiento', 'días')}
            <Switch checked={s.mfaRequiredForAdmins} onChange={(v) => set('mfaRequiredForAdmins', v)} label="MFA obligatorio para administradores" />
            <Field label="Rol por defecto (aprovisionamiento SSO)">{(id) => <Select id={id} value={s.autoProvisionDefaultRole} onChange={(e) => set('autoProvisionDefaultRole', e.target.value)}>{roles.data?.items?.filter((r: any) => r.code !== 'ADMIN').map((r: any) => <option key={r.code} value={r.code}>{r.name}</option>)}</Select>}</Field>
          </div>
        </Card>
        <Card title="Finanzas">
          <div className="col gap-4">
            {num('teamExpenseReceiptThreshold', 'Umbral de gasto de equipo que exige boleta (RN-08)', undefined, 'S/')}
            <Field label="Umbrales de alerta de presupuesto (%)" hint="Separados por coma">{(id) => <Input id={id} value={s.budgetAlertThresholds} onChange={(e) => set('budgetAlertThresholds', e.target.value)} />}</Field>
            {num('maxFileSizeMb', 'Tamaño máximo de boletas y adjuntos', undefined, 'MB')}
            {num('retentionYearsFinance', 'Retención de datos financieros', 'Validar con Legal', 'años')}
          </div>
        </Card>
        <Card title="Productividad">
          <div className="col gap-4">
            {num('occurrenceWindowDays', 'Ventana de generación de ocurrencias', 'RF-032', 'días')}
            {num('reopenWindowDays', 'Plazo para reabrir actividades (RN-06)', undefined, 'días')}
            {num('archiveAfterDays', 'Archivado automático de actividades cerradas', undefined, 'días')}
          </div>
        </Card>
      </div>
    </div>
  );
}
