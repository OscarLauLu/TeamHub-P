import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, LayoutDashboard, ListChecks, Lock, Mail, ShieldCheck, Wallet } from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { Button, Checkbox, Field, Input, Spinner } from '../../ui/core';
import { ApiError, errMsg, get, post, refreshSession } from '../../lib/api';
import { ProviderLogo } from '../../lib/icons';

function AuthFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-page">
      <section className="auth-hero" aria-hidden>
        <span className="orb" style={{ width: 380, height: 380, right: -120, top: -80 }} />
        <span className="orb" style={{ width: 260, height: 260, left: -80, bottom: 40, animationDelay: '-6s' }} />
        <div className="row" style={{ gap: 12, fontSize: 22, fontWeight: 800 }}>
          <span className="brand-mark" style={{ width: 38, height: 38, background: '#fff' }}><svg width="18" height="18" viewBox="0 0 24 24"><path d="M12 2 22 12 12 22 2 12Z" fill="#1F4E79" /></svg></span>TeamHub
        </div>
        <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1, duration: 0.5 }}>
          <h1>Productividad y finanzas del equipo, en un solo lugar.</h1>
          <ul style={{ listStyle: 'none', padding: 0, marginTop: 28 }}>
            {[[ListChecks, 'Actividades recurrentes, pendientes y registro de tiempo'], [Wallet, 'Gastos, ingresos, presupuestos y boletas'], [LayoutDashboard, 'Dashboards por módulo, en tiempo real']].map(([I, t]: any, i) => (
              <motion.li key={t} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 + i * 0.1 }}><span style={{ width: 34, height: 34, borderRadius: 10, background: 'rgba(255,255,255,.12)', display: 'grid', placeItems: 'center' }}><I size={18} /></span>{t}</motion.li>
            ))}
          </ul>
        </motion.div>
        <span style={{ color: '#9FB6CC', fontSize: 13 }}>© {new Date().getFullYear()} TeamHub · Lima, Perú</span>
      </section>
      <section className="auth-panel">
        <motion.div className="auth-card" initial={{ opacity: 0, y: 18, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}>
          {children}
        </motion.div>
      </section>
    </div>
  );
}

function PasswordInput({ id, value, onChange, invalid, autoComplete = 'current-password', autoFocus }: any) {
  const [show, setShow] = useState(false);
  return (
    <div className="input-group">
      <span className="input-icon"><Lock size={16} /></span>
      <Input id={id} type={show ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)} invalid={invalid} autoComplete={autoComplete} autoFocus={autoFocus} style={{ paddingRight: 40 }} />
      <button type="button" className="icon-btn input-suffix" style={{ width: 30, height: 30 }} aria-label={show ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setShow((s) => !s)}>{show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </div>
  );
}

export function SsoButtons({ providers, hint }: { providers: any[]; hint?: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!providers.length) return null;
  return (
    <div className="grid adaptive" style={{ gridTemplateColumns: providers.length > 1 ? '1fr 1fr' : '1fr', gap: 10 }}>
      {providers.map((p, i) => (
        <motion.button key={p.id} type="button" className="sso-btn" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 * i }}
          onClick={() => { setBusy(p.id); window.location.href = `/api/v1/auth/sso/${p.id}${hint ? `?login_hint=${encodeURIComponent(hint)}` : ''}`; }}>
          {busy === p.id ? <Spinner size={16} /> : <ProviderLogo type={p.type} />}{p.displayName}
        </motion.button>
      ))}
    </div>
  );
}

// ================= Login (UC-01, UC-02) =================
export function LoginPage() {
  const { login, completeMfa, logoutReason } = useAuth();
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const [email, setEmail] = useState(() => localStorage.getItem('th:lastEmail') || '');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(!!localStorage.getItem('th:lastEmail'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(sp.get('error'));
  const [shake, setShake] = useState(0);
  const [mfa, setMfa] = useState<string | null>(null);
  const [providers, setProviders] = useState<any[]>([]);
  const [otherMode, setOtherMode] = useState(false);
  useEffect(() => { get('/auth/providers').then((d) => setProviders(d.items)).catch(() => {}); }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) { setError('Ingresa tu correo y contraseña.'); setShake((s) => s + 1); return; }
    setLoading(true); setError(null);
    try {
      const r = await login(email.trim(), password, remember);
      if (remember) localStorage.setItem('th:lastEmail', email.trim()); else localStorage.removeItem('th:lastEmail');
      if (r.mfaRequired) { setMfa(r.mfaToken!); return; }
      nav(sp.get('next') || '/inicio', { replace: true });
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.code === 'AUTH-005' && e2.data?.providerId) { window.location.href = `/api/v1/auth/sso/${e2.data.providerId}?login_hint=${encodeURIComponent(email)}`; return; }
      setError(errMsg(err)); setShake((s) => s + 1); setPassword('');
    } finally { setLoading(false); }
  };

  if (mfa) return <AuthFrame><MfaStep onCancel={() => setMfa(null)} onSubmit={async (code) => { await completeMfa(mfa, code); nav(sp.get('next') || '/inicio', { replace: true }); }} /></AuthFrame>;

  return (
    <AuthFrame>
      <AnimatePresence mode="wait">
        {otherMode ? (
          <motion.div key="other" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
            <OtherProvider email={email} onBack={() => setOtherMode(false)} />
          </motion.div>
        ) : (
          <motion.form key="login" onSubmit={submit} noValidate initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }}>
            <h2 style={{ textAlign: 'center', fontSize: 22 }}>Iniciar sesión</h2>
            <p className="muted small" style={{ textAlign: 'center', marginTop: 6, marginBottom: 22 }}>Bienvenido de vuelta a TeamHub</p>
            <AnimatePresence>{(error || logoutReason) && <motion.div className={`banner ${error ? 'bad' : 'info'} mb-3`} role="alert" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>{error || logoutReason}</motion.div>}</AnimatePresence>
            <motion.div key={shake} animate={shake ? { x: [0, -8, 8, -6, 6, 0] } : {}} transition={{ duration: 0.35 }} className="col gap-4">
              <Field label="Correo corporativo">{(id) => (
                <div className="input-group"><span className="input-icon"><Mail size={16} /></span><Input id={id} type="email" autoComplete="username" placeholder="nombre@empresa.com.pe" value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!error && !email} autoFocus={!email} /></div>
              )}</Field>
              <Field label="Contraseña">{(id) => <PasswordInput id={id} value={password} onChange={setPassword} invalid={!!error} autoFocus={!!email} />}</Field>
            </motion.div>
            <div className="row between mt-3">
              <Checkbox checked={remember} onChange={setRemember} label={<span className="small">Recordarme</span>} />
              <Link to="/recuperar" className="small">¿Olvidaste tu contraseña?</Link>
            </div>
            <Button type="submit" variant="primary" size="lg" block loading={loading} className="mt-4">Ingresar</Button>
            {providers.length > 0 && <div className="or-sep">o continúa con</div>}
            <SsoButtons providers={providers} />
            <div style={{ textAlign: 'center', marginTop: 14 }}><button type="button" className="link small" onClick={() => setOtherMode(true)}>Otro proveedor (SSO empresarial) →</button></div>
          </motion.form>
        )}
      </AnimatePresence>
    </AuthFrame>
  );
}

function OtherProvider({ email: initial, onBack }: { email: string; onBack: () => void }) {
  const [email, setEmail] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault(); setLoading(true); setError(null);
    try { const d = await post('/auth/sso/discover', { email }); window.location.href = d.url; }
    catch (err) { setError((err as ApiError).status === 404 ? 'No encontramos un proveedor SSO para tu dominio. Ingresa con tu contraseña o consulta a tu administrador.' : errMsg(err)); setLoading(false); }
  };
  return (
    <form onSubmit={go}>
      <button type="button" className="link small row" onClick={onBack}><ArrowLeft size={14} /> Volver</button>
      <h2 className="mt-3" style={{ fontSize: 20 }}>SSO empresarial</h2>
      <p className="muted small mt-2 mb-4">Escribe tu correo corporativo y te redirigiremos al proveedor de identidad configurado para tu organización (Okta, ADFS, Entra ID, etc.).</p>
      <Field label="Correo corporativo" error={error}>{(id) => <Input id={id} type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} invalid={!!error} placeholder="nombre@empresa.com.pe" />}</Field>
      <Button type="submit" variant="primary" block size="lg" className="mt-4" loading={loading}>Continuar</Button>
    </form>
  );
}

export function MfaStep({ onSubmit, onCancel }: { onSubmit: (code: string) => Promise<void>; onCancel?: () => void }) {
  const [digits, setDigits] = useState(['', '', '', '', '', '']);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const submit = async (code: string) => {
    setLoading(true); setErr(null);
    try { await onSubmit(code); } catch (e) { setErr(errMsg(e)); setDigits(['', '', '', '', '', '']); refs.current[0]?.focus(); } finally { setLoading(false); }
  };
  const set = (i: number, v: string) => {
    const clean = v.replace(/\D/g, '');
    if (clean.length > 1) { const arr = clean.slice(0, 6).split(''); const next = [...digits]; arr.forEach((d, j) => { if (i + j < 6) next[i + j] = d; }); setDigits(next); if (next.every(Boolean)) submit(next.join('')); else refs.current[Math.min(5, i + arr.length)]?.focus(); return; }
    const next = [...digits]; next[i] = clean; setDigits(next);
    if (clean && i < 5) refs.current[i + 1]?.focus();
    if (next.every(Boolean)) submit(next.join(''));
  };
  return (
    <div style={{ textAlign: 'center' }}>
      <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: 'spring', stiffness: 400, damping: 18 }} style={{ width: 60, height: 60, borderRadius: 18, background: 'var(--c-primary-soft)', color: 'var(--c-accent)', display: 'grid', placeItems: 'center', margin: '0 auto 14px' }}><ShieldCheck size={30} /></motion.div>
      <h2 style={{ fontSize: 20 }}>Verificación en dos pasos</h2>
      <p className="muted small mt-2 mb-4">Ingresa el código de 6 dígitos de tu app de autenticación.</p>
      <motion.div className="otp-inputs" animate={err ? { x: [0, -8, 8, -5, 5, 0] } : {}} transition={{ duration: 0.35 }}>
        {digits.map((d, i) => (
          <input key={i} ref={(el) => (refs.current[i] = el)} inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'} maxLength={6} value={d} autoFocus={i === 0} aria-label={`Dígito ${i + 1}`}
            onChange={(e) => set(i, e.target.value)} onKeyDown={(e) => { if (e.key === 'Backspace' && !d && i > 0) refs.current[i - 1]?.focus(); }} disabled={loading} />
        ))}
      </motion.div>
      {err && <div className="field-error" style={{ justifyContent: 'center', marginTop: 10 }}>{err}</div>}
      {loading && <div className="mt-3"><Spinner /></div>}
      {onCancel && <button type="button" className="link small mt-4" onClick={onCancel}>Usar otra cuenta</button>}
    </div>
  );
}

// ================= Recuperar / restablecer (UC-04) =================
export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <AuthFrame>
      <Link to="/login" className="small row"><ArrowLeft size={14} /> Volver a iniciar sesión</Link>
      <AnimatePresence mode="wait">
        {sent ? (
          <motion.div key="ok" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} style={{ textAlign: 'center', paddingTop: 20 }}>
            <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 400, damping: 15, delay: 0.1 }}><CheckCircle2 size={56} color="var(--c-success)" /></motion.div>
            <h2 className="mt-3" style={{ fontSize: 20 }}>Revisa tu correo</h2>
            <p className="muted small mt-2">Si el correo existe, te enviaremos un enlace para restablecer tu contraseña. Vence en 30 minutos.</p>
          </motion.div>
        ) : (
          <motion.form key="f" onSubmit={async (e) => { e.preventDefault(); setLoading(true); setErr(null); try { await post('/auth/password/forgot', { email }); setSent(true); } catch (x) { setErr(errMsg(x)); } finally { setLoading(false); } }}>
            <h2 className="mt-4" style={{ fontSize: 20 }}>¿Olvidaste tu contraseña?</h2>
            <p className="muted small mt-2 mb-4">Te enviaremos un enlace de un solo uso.</p>
            <Field label="Correo" error={err}>{(id) => <Input id={id} type="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Button type="submit" variant="primary" block size="lg" className="mt-4" loading={loading} disabled={!email}>Enviar enlace</Button>
          </motion.form>
        )}
      </AnimatePresence>
    </AuthFrame>
  );
}

export function PasswordStrength({ password, email }: { password: string; email?: string }) {
  const [errors, setErrors] = useState<string[]>([]);
  useEffect(() => {
    if (!password) { setErrors([]); return; }
    const t = setTimeout(() => post('/auth/password/policy-check', { password, email }).then((d) => setErrors(d.errors)).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [password, email]);
  const score = !password ? 0 : Math.min(4, [password.length >= 12, /[A-Z]/.test(password) && /[a-z]/.test(password), /\d/.test(password), /[^A-Za-z0-9]/.test(password)].filter(Boolean).length - (errors.length ? 1 : 0) + (password.length >= 16 ? 1 : 0));
  const colors = ['var(--c-danger)', 'var(--c-danger)', 'var(--c-warning)', 'var(--c-accent)', 'var(--c-success)'];
  return (
    <div className="col gap-1" aria-live="polite">
      <div className="pwd-meter">{[0, 1, 2, 3].map((i) => <span key={i} style={{ background: i < score ? colors[score] : undefined }} />)}</div>
      {password && (errors.length ? <span className="xs danger-text">{errors[0]}</span> : <span className="xs success-text">Contraseña segura ✓</span>)}
      {!password && <span className="xs faint">Mínimo 12 caracteres; combina mayúsculas, minúsculas, números y símbolos.</span>}
    </div>
  );
}

function SetPasswordForm({ title, sub, onSubmit, email, cta }: { title: string; sub: string; onSubmit: (p: string) => Promise<void>; email?: string; cta: string }) {
  const [p1, setP1] = useState(''); const [p2, setP2] = useState('');
  const [err, setErr] = useState<string | null>(null); const [loading, setLoading] = useState(false);
  return (
    <form onSubmit={async (e) => { e.preventDefault(); if (p1 !== p2) { setErr('Las contraseñas no coinciden.'); return; } setLoading(true); setErr(null); try { await onSubmit(p1); } catch (x) { setErr(errMsg(x)); } finally { setLoading(false); } }}>
      <div style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--c-primary-soft)', color: 'var(--c-accent)', display: 'grid', placeItems: 'center', marginBottom: 12 }}><KeyRound size={26} /></div>
      <h2 style={{ fontSize: 20 }}>{title}</h2>
      <p className="muted small mt-2 mb-4">{sub}</p>
      {err && <div className="banner bad mb-3">{err}</div>}
      <div className="col gap-3">
        <Field label="Nueva contraseña">{(id) => <PasswordInput id={id} value={p1} onChange={setP1} autoComplete="new-password" autoFocus />}</Field>
        <PasswordStrength password={p1} email={email} />
        <Field label="Repite la contraseña" error={p2 && p1 !== p2 ? 'No coincide' : null}>{(id) => <PasswordInput id={id} value={p2} onChange={setP2} autoComplete="new-password" invalid={!!p2 && p1 !== p2} />}</Field>
      </div>
      <Button type="submit" variant="primary" block size="lg" className="mt-4" loading={loading} disabled={!p1 || p1 !== p2}>{cta}</Button>
    </form>
  );
}

export function ResetPage() {
  const [sp] = useSearchParams(); const nav = useNavigate();
  const [done, setDone] = useState(false);
  return (
    <AuthFrame>
      {done ? (
        <motion.div initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} style={{ textAlign: 'center' }}>
          <CheckCircle2 size={56} color="var(--c-success)" /><h2 className="mt-3" style={{ fontSize: 20 }}>Contraseña actualizada</h2>
          <p className="muted small mt-2">Cerramos tus otras sesiones por seguridad.</p>
          <Button variant="primary" className="mt-4" onClick={() => nav('/login')}>Iniciar sesión</Button>
        </motion.div>
      ) : (
        <SetPasswordForm title="Define una nueva contraseña" sub="El enlace es de un solo uso." cta="Guardar contraseña" onSubmit={async (p) => { await post('/auth/password/reset', { token: sp.get('token'), password: p }); setDone(true); }} />
      )}
    </AuthFrame>
  );
}

export function InvitePage() {
  const [sp] = useSearchParams(); const nav = useNavigate(); const { adoptSession } = useAuth();
  const token = sp.get('token') || '';
  const [info, setInfo] = useState<any>(null); const [err, setErr] = useState<string | null>(null);
  useEffect(() => { get(`/auth/invitations/${encodeURIComponent(token)}`).then(setInfo).catch((e) => setErr(errMsg(e))); }, [token]);
  return (
    <AuthFrame>
      {err ? <div className="banner bad">{err}</div> : !info ? <div style={{ textAlign: 'center' }}><Spinner /></div> : (
        <>
          <SetPasswordForm title="Activa tu cuenta" sub={`Hola ${info.email}. Define una contraseña para ingresar a TeamHub.`} email={info.email} cta="Activar cuenta"
            onSubmit={async (p) => { const d = await post('/auth/invitations/accept', { token, password: p }); await adoptSession(d); nav('/inicio', { replace: true }); }} />
          {info.providers?.length > 0 && <><div className="or-sep">o activa con</div><SsoButtons providers={info.providers} hint={info.email} /></>}
        </>
      )}
    </AuthFrame>
  );
}

// Destino del callback SSO: el backend ya fijó la cookie de refresh; aquí se obtiene el token de acceso.
export function AuthCompletePage() {
  const [sp] = useSearchParams(); const nav = useNavigate(); const { adoptSession } = useAuth();
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (sp.get('status') === 'error') { setErr(sp.get('message') || 'No se pudo iniciar sesión.'); return; }
    if (sp.get('mode') === 'link') { nav(`/perfil/seguridad?vinculado=${encodeURIComponent(sp.get('provider') || '')}`, { replace: true }); return; }
    refreshSession().then(async (d) => { if (!d) throw new Error('No se pudo completar el inicio de sesión.'); await adoptSession(d); nav('/inicio', { replace: true }); }).catch((e) => setErr(errMsg(e)));
  }, [sp, nav, adoptSession]);
  return (
    <AuthFrame>
      {err ? (<><div className="banner bad mb-4">{err}</div><Link to="/login"><Button variant="primary" block>Volver a iniciar sesión</Button></Link></>) : (
        <div style={{ textAlign: 'center' }}><Spinner size={32} /><p className="muted mt-3">Completando inicio de sesión…</p></div>
      )}
    </AuthFrame>
  );
}

export { PasswordInput, SetPasswordForm };
