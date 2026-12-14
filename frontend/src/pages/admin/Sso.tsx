import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { CheckCircle2, Copy, KeyRound, PlugZap, Plus, Trash2, XCircle } from 'lucide-react';
import { Button, Card, Chip, Empty, Field, Input, Select, SkeletonRows, Switch, Textarea } from '../../ui/core';
import { Drawer, useConfirm, useToast } from '../../ui/overlay';
import { ProviderLogo } from '../../lib/icons';
import { del, errMsg, get, post, put } from '../../lib/api';
import { dateTime } from '../../lib/format';

const TYPES: Record<string, { label: string; help: string }> = {
  MICROSOFT: { label: 'Microsoft Entra ID', help: 'Registra una aplicación en Entra ID (Azure AD) › Registros de aplicaciones. Tipo: Web. Copia el Client ID, crea un secreto e indica el tenant (o "common" para varias organizaciones).' },
  GOOGLE: { label: 'Google', help: 'En Google Cloud Console › APIs y servicios › Credenciales, crea un "ID de cliente OAuth" de tipo Aplicación web.' },
  APPLE: { label: 'Apple', help: 'Requiere un Services ID y un client secret (JWT firmado con tu llave de Apple). Respuesta por form_post.' },
  GITHUB: { label: 'GitHub', help: 'GitHub › Settings › Developer settings › OAuth Apps. GitHub usa OAuth 2.0 (no OIDC); se lee el correo verificado principal.' },
  GENERIC_OIDC: { label: 'OIDC genérico', help: 'Okta, Auth0, Keycloak, Ping, etc. Indica el issuer; la configuración se lee de /.well-known/openid-configuration.' },
  GENERIC_SAML: { label: 'SAML 2.0 genérico', help: 'ADFS, Okta SAML, Entra ID SAML, etc. Indica la URL de SSO del IdP y su certificado X.509. Entity ID del SP: teamhub.' },
};

/** Proveedores de identidad para SSO multi-proveedor (UC-11b, RF-002a–c). */
export default function AdminSso() {
  const qc = useQueryClient(); const toast = useToast(); const confirm = useConfirm();
  const q = useQuery({ queryKey: ['idps'], queryFn: () => get('/admin/identity-providers') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => get('/roles') });
  const [edit, setEdit] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<any>(null);
  useEffect(() => setTest(null), [edit?.id]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['idps'] });
  const save = async (extra: any = {}) => {
    setBusy(true);
    try {
      const body = { ...edit, allowedDomains: edit.allowedDomainsText, ...extra };
      const r = edit.id ? await put(`/admin/identity-providers/${edit.id}`, body) : await post('/admin/identity-providers', body);
      toast.success(edit.id ? 'Proveedor actualizado' : 'Proveedor creado', { body: !edit.id ? 'Prueba la conexión y luego habilítalo.' : undefined });
      setEdit({ ...r, allowedDomainsText: r.allowedDomains.join(', '), clientSecret: '' }); refresh();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  };
  const runTest = async () => {
    setTest({ loading: true });
    try { const r = await post(`/admin/identity-providers/${edit.id}/test`); setTest({ ok: true, ...r }); refresh(); }
    catch (e) { setTest({ ok: false, detail: errMsg(e) }); refresh(); }
  };
  const copy = (t: string) => { navigator.clipboard.writeText(t); toast.info('Copiado al portapapeles'); };
  const startNew = (type: string) => setEdit({ type, displayName: TYPES[type].label.replace(' genérico', '').replace(' 2.0', ''), clientId: '', clientSecret: '', issuer: '', metadataUrl: '', config: type === 'MICROSOFT' ? { tenant: 'common' } : {}, allowedDomainsText: '', autoProvision: false, enforceSso: false, defaultRole: 'MEMBER', idpCert: '' });
  const p = edit;
  return (
    <div>
      <div className="banner info mb-4"><KeyRound size={16} /><span>Los usuarios podrán ingresar con <b>Microsoft, Google</b> u otro proveedor compatible con <b>OpenID Connect o SAML 2.0</b>. Agregar un proveedor es configuración, no código. Los secretos se guardan cifrados (Key Vault en Azure).</span></div>
      <div className="grid grid-3 mb-4">
        {Object.entries(TYPES).map(([k, t], i) => (
          <motion.button key={k} type="button" className="card clickable row" style={{ textAlign: 'left', gap: 12, border: '1px solid var(--c-border)' }} onClick={() => startNew(k)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.04 }}>
            <span className="notif-icon" style={{ background: 'var(--c-surface-2)' }}><ProviderLogo type={k} size={20} /></span>
            <div className="grow"><b className="small">{t.label}</b><div className="xs muted">{k === 'GENERIC_SAML' ? 'SAML 2.0' : k === 'GITHUB' ? 'OAuth 2.0' : 'OpenID Connect'}</div></div><Plus size={16} />
          </motion.button>
        ))}
      </div>
      <Card title="Proveedores configurados" className="pad-0" style={{ padding: 16 }}>
        {q.isLoading ? <SkeletonRows rows={3} /> : !q.data?.items?.length ? <Empty icon={<KeyRound size={26} />} title="Sin proveedores SSO">Elige un proveedor arriba para configurarlo.</Empty> : (
          <table className="table responsive"><thead><tr><th>Proveedor</th><th>Dominios permitidos</th><th>Opciones</th><th>Prueba</th><th>Estado</th></tr></thead>
            <tbody>{q.data.items.map((x: any) => (
              <tr key={x.id} className="clickable" onClick={() => setEdit({ ...x, allowedDomainsText: x.allowedDomains.join(', '), clientSecret: '' })}>
                <td data-label="Proveedor"><span className="row"><ProviderLogo type={x.type} /><b className="small">{x.displayName}</b><span className="xs muted">{x.protocol}</span></span></td>
                <td data-label="Dominios" className="small">{x.allowedDomains.join(', ') || <span className="faint">Cualquiera</span>}</td>
                <td data-label="Opciones"><div className="row wrap" style={{ gap: 4 }}>{x.autoProvision && <Chip sm tone="info">Auto-aprovisiona</Chip>}{x.enforceSso && <Chip sm tone="warn">SSO obligatorio</Chip>}</div></td>
                <td data-label="Prueba">{x.lastTestAt ? <Chip sm tone={x.lastTestOk ? 'ok' : 'bad'}>{x.lastTestOk ? 'OK' : 'Falló'} · {dateTime(x.lastTestAt)}</Chip> : <span className="xs faint">Sin probar</span>}</td>
                <td data-label="Estado" onClick={(e) => e.stopPropagation()}><Switch checked={x.enabled} onChange={async (v) => { try { await put(`/admin/identity-providers/${x.id}`, { enabled: v }); toast.success(v ? 'Proveedor habilitado: ya aparece en el inicio de sesión' : 'Proveedor deshabilitado'); refresh(); } catch (e) { toast.error(errMsg(e)); } }} /></td>
              </tr>
            ))}</tbody></table>
        )}
      </Card>

      <Drawer open={!!p} onClose={() => setEdit(null)} wide title={<span className="row">{p && <ProviderLogo type={p.type} size={20} />}{p?.id ? p.displayName : `Nuevo proveedor · ${TYPES[p?.type]?.label || ''}`}</span>}
        footer={p && <>{p.id && <Button variant="danger-subtle" icon={<Trash2 size={15} />} onClick={async () => { if (await confirm({ title: `¿Eliminar ${p.displayName}?`, body: 'Los usuarios vinculados deberán ingresar con otro método.', danger: true, confirmLabel: 'Eliminar' })) { await del(`/admin/identity-providers/${p.id}`); refresh(); setEdit(null); } }}>Eliminar</Button>}<span className="grow" />
          {p.id && <Button icon={<PlugZap size={15} />} onClick={runTest} loading={test?.loading}>Probar conexión</Button>}
          <Button variant="primary" loading={busy} onClick={() => save()}>{p.id ? 'Guardar' : 'Crear proveedor'}</Button></>}>
        {p && (
          <div className="col gap-4">
            <div className="banner info small">{TYPES[p.type].help}</div>
            {p.id && (
              <Field label="URL de retorno (redirect URI / ACS)" hint="Regístrala exactamente así en el proveedor.">{(id) => <div className="row"><Input id={id} readOnly value={p.redirectUri} /><Button iconOnly icon={<Copy size={15} />} aria-label="Copiar" onClick={() => copy(p.redirectUri)} /></div>}</Field>
            )}
            <AnimatePresence>{test && !test.loading && (
              <motion.div className={`banner ${test.ok ? 'ok' : 'bad'}`} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>{test.ok ? <CheckCircle2 size={16} /> : <XCircle size={16} />}<span>{test.detail}</span></motion.div>
            )}</AnimatePresence>
            <div className="grid grid-2">
              <Field label="Nombre visible (texto del botón)" required>{(id) => <Input id={id} value={p.displayName} onChange={(e) => setEdit({ ...p, displayName: e.target.value })} />}</Field>
              <Field label="Orden">{(id) => <Input id={id} type="number" value={p.sortOrder || 0} onChange={(e) => setEdit({ ...p, sortOrder: +e.target.value })} />}</Field>
              {p.type !== 'GENERIC_SAML' && <Field label="Client ID" required>{(id) => <Input id={id} value={p.clientId || ''} onChange={(e) => setEdit({ ...p, clientId: e.target.value })} />}</Field>}
              {p.type !== 'GENERIC_SAML' && <Field label="Client secret" hint={p.hasSecret ? 'Configurado. Déjalo vacío para mantenerlo.' : undefined}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={p.clientSecret || ''} placeholder={p.hasSecret ? '••••••••' : ''} onChange={(e) => setEdit({ ...p, clientSecret: e.target.value })} />}</Field>}
              {p.type === 'MICROSOFT' && <Field label="Tenant" hint="ID o dominio del tenant; 'common' u 'organizations' para multi-tenant.">{(id) => <Input id={id} value={p.config?.tenant || ''} onChange={(e) => setEdit({ ...p, config: { ...p.config, tenant: e.target.value } })} />}</Field>}
              {['GENERIC_OIDC', 'APPLE'].includes(p.type) && <Field label="Issuer" required={p.type === 'GENERIC_OIDC'}>{(id) => <Input id={id} value={p.issuer || ''} placeholder="https://empresa.okta.com" onChange={(e) => setEdit({ ...p, issuer: e.target.value })} />}</Field>}
              {p.type === 'GENERIC_OIDC' && <Field label="URL de metadata (opcional)">{(id) => <Input id={id} value={p.metadataUrl || ''} onChange={(e) => setEdit({ ...p, metadataUrl: e.target.value })} />}</Field>}
              {p.type === 'GENERIC_SAML' && <Field label="URL de SSO del IdP" required className="span-2">{(id) => <Input id={id} value={p.config?.ssoUrl || ''} placeholder="https://adfs.empresa.com/adfs/ls/" onChange={(e) => setEdit({ ...p, config: { ...p.config, ssoUrl: e.target.value } })} />}</Field>}
            </div>
            {p.type === 'GENERIC_SAML' && <Field label="Certificado X.509 del IdP (PEM)" hint={p.hasCert ? 'Configurado. Pega uno nuevo para reemplazarlo.' : undefined}>{(id) => <Textarea id={id} rows={5} value={p.idpCert?.startsWith('••••') ? '' : p.idpCert || ''} placeholder="-----BEGIN CERTIFICATE-----" onChange={(e) => setEdit({ ...p, idpCert: e.target.value })} style={{ fontFamily: 'monospace', fontSize: 12 }} />}</Field>}
            <hr className="divider" />
            <Field label="Dominios permitidos" hint="Separados por coma, p. ej. empresa.com.pe. Vacío = cualquier dominio. También habilita el descubrimiento por correo (“Otro proveedor”).">{(id) => <Input id={id} value={p.allowedDomainsText} onChange={(e) => setEdit({ ...p, allowedDomainsText: e.target.value })} placeholder="empresa.com.pe" />}</Field>
            <div className="grid grid-2">
              <div className="col gap-2"><Switch checked={!!p.autoProvision} onChange={(v) => setEdit({ ...p, autoProvision: v })} label={<b className="small">Aprovisionamiento automático</b>} /><span className="xs muted">Crea la cuenta al primer ingreso si el correo está verificado.</span></div>
              <Field label="Rol por defecto">{(id) => <Select id={id} value={p.defaultRole} disabled={!p.autoProvision} onChange={(e) => setEdit({ ...p, defaultRole: e.target.value })}>{roles.data?.items?.filter((r: any) => r.code !== 'ADMIN').map((r: any) => <option key={r.code} value={r.code}>{r.name}</option>)}</Select>}</Field>
              <div className="col gap-2 span-2"><Switch checked={!!p.enforceSso} onChange={(v) => setEdit({ ...p, enforceSso: v })} label={<b className="small">SSO obligatorio para los dominios permitidos</b>} /><span className="xs muted">Desactiva el ingreso con contraseña local para esos dominios (RF-002c).</span></div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
