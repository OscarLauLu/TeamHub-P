import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell, CheckSquare, ChevronsLeft, ChevronsRight, CircleDollarSign, Home, LogOut, Menu as MenuIcon, Moon, Plus, Search, Settings, Sun, User, Keyboard, Receipt, TrendingUp, ListTodo,
  AlertTriangle, AtSign, CalendarClock, Clock, MessageSquare, PiggyBank, ShieldAlert, UserPlus, Users, Check, FileSearch, BellRing, Laptop,
} from 'lucide-react';
import { useAuth } from '../auth/AuthContext';
import { Avatar, Spinner, cx } from '../ui/core';
import { Menu, Modal, useToast } from '../ui/overlay';
import { get, getAccessToken, post } from '../lib/api';
import { useDebounced, useHotkey, useMedia } from '../lib/hooks';
import { timeAgo } from '../lib/format';

const NAV = [
  { to: '/inicio', label: 'Inicio', icon: Home },
  { to: '/productividad', label: 'Productividad', icon: CheckSquare },
  { to: '/finanzas', label: 'Finanzas', icon: CircleDollarSign },
];

export default function Shell() {
  const { me, logout, can, savePrefs, isAdmin } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const mobile = useMedia('(max-width: 767px)');
  const [collapsed, setCollapsed] = useState<boolean>(!!me?.preferences?.sidebarCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const showAdmin = isAdmin || ['admin:users', 'admin:roles', 'admin:settings', 'admin:sso', 'admin:audit:read'].some(can);

  useEffect(() => setMobileOpen(false), [loc.pathname]);
  useHotkey('mod+k', () => setPalette(true));
  useHotkey('/', () => setPalette(true));
  useHotkey('?', () => setHelp(true));
  useHotkey('n', () => nav('/productividad/actividades?nuevo=1'));
  useHotkey('g', () => nav('/finanzas/gastos?nuevo=1'));

  const toggleCollapse = () => { const c = !collapsed; setCollapsed(c); savePrefs({ sidebarCollapsed: c }).catch(() => {}); };
  const theme = me?.preferences?.theme || 'system';
  const width = mobile ? 260 : collapsed ? 64 : 240;

  return (
    <div className="shell">
      <a href="#main" className="skip-link">Saltar al contenido</a>
      <header className="topbar">
        <button type="button" className="icon-btn mobile-only" aria-label="Abrir menú" onClick={() => setMobileOpen((o) => !o)}><MenuIcon size={20} /></button>
        <NavLink to="/inicio" className="brand" aria-label="TeamHub — inicio">
          <span className="brand-mark"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M12 2 22 12 12 22 2 12Z" fill="#fff" /></svg></span>
          <span className="brand-text">TeamHub</span>
        </NavLink>
        <button type="button" className="searchbox" onClick={() => setPalette(true)} aria-label="Buscar (Ctrl+K)">
          <Search size={16} /><span>Buscar actividades, gastos, boletas…</span><kbd>Ctrl K</kbd>
        </button>
        <div className="topbar-actions">
          <button type="button" className="icon-btn mobile-only" aria-label="Buscar" onClick={() => setPalette(true)}><Search size={19} /></button>
          <Notifications open={notifOpen} setOpen={setNotifOpen} />
          <Menu align="right" trigger={({ toggle }) => (
            <button type="button" className="icon-btn" style={{ width: 'auto', padding: '0 6px', gap: 8, display: 'flex' }} onClick={toggle} aria-label="Menú de usuario">
              <Avatar name={me?.fullName} url={me?.avatarUrl} />
            </button>
          )} items={[
            { section: me?.email || '' },
            { label: 'Mi perfil', icon: <User size={16} />, onClick: () => nav('/perfil') },
            { label: 'Preferencias', icon: <Settings size={16} />, onClick: () => nav('/perfil/preferencias') },
            { label: theme === 'dark' ? 'Tema claro' : 'Tema oscuro', icon: theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />, onClick: () => savePrefs({ theme: theme === 'dark' ? 'light' : 'dark' }) },
            { label: 'Atajos de teclado', icon: <Keyboard size={16} />, onClick: () => setHelp(true) },
            'sep',
            { label: 'Cerrar sesión', icon: <LogOut size={16} />, danger: true, onClick: () => logout() },
          ]} />
        </div>
      </header>

      <AnimatePresence>{mobile && mobileOpen && <motion.div className="backdrop" style={{ top: 'var(--topbar-h)', zIndex: 84 }} onClick={() => setMobileOpen(false)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />}</AnimatePresence>
      <motion.nav className="sidebar" aria-label="Módulos" animate={{ width, x: mobile && !mobileOpen ? -280 : 0 }} transition={{ type: 'spring', stiffness: 380, damping: 36 }} initial={false}>
        {NAV.map((n) => <NavItem key={n.to} to={n.to} label={n.label} icon={n.icon} collapsed={collapsed && !mobile} />)}
        <div className="spacer" />
        {showAdmin && <NavItem to="/configuracion" label="Configuración" icon={Settings} collapsed={collapsed && !mobile} />}
        {!mobile && (
          <button type="button" className="nav-item" onClick={toggleCollapse} aria-label={collapsed ? 'Expandir menú' : 'Contraer menú'} title={collapsed ? 'Expandir menú' : 'Contraer menú'}>
            {collapsed ? <ChevronsRight size={18} /> : <ChevronsLeft size={18} />}{!collapsed && <span className="small">Contraer menú</span>}
          </button>
        )}
      </motion.nav>

      <main className="main" id="main" tabIndex={-1}>
        <Outlet />
      </main>

      <nav className="bottom-nav" aria-label="Navegación inferior">
        {NAV.map((n) => <NavLink key={n.to} to={n.to} className={({ isActive }) => cx(isActive && 'active')}><n.icon size={20} />{n.label}</NavLink>)}
      </nav>
      <Menu align="right" trigger={({ toggle, open }) => (
        <motion.button type="button" className="fab" aria-label="Registro rápido" onClick={toggle} animate={{ rotate: open ? 45 : 0 }}><Plus size={26} /></motion.button>
      )} items={[
        { label: 'Registrar gasto', icon: <Receipt size={16} />, onClick: () => nav('/finanzas/gastos?nuevo=1') },
        { label: 'Registrar ingreso', icon: <TrendingUp size={16} />, onClick: () => nav('/finanzas/ingresos?nuevo=1') },
        { label: 'Nuevo pendiente', icon: <ListTodo size={16} />, onClick: () => nav('/productividad/pendientes') },
        { label: 'Boleta con cámara', icon: <Receipt size={16} />, onClick: () => nav('/finanzas/gastos?nuevo=1&camara=1') },
      ]} />

      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <Modal open={help} onClose={() => setHelp(false)} title="Atajos de teclado">
        <table className="table"><tbody>
          {[['Ctrl + K  ·  /', 'Búsqueda global y acciones'], ['N', 'Nueva actividad'], ['G', 'Registrar gasto'], ['?', 'Ver esta ayuda'], ['Ctrl + Enter', 'Guardar el panel abierto'], ['Esc', 'Cerrar panel o diálogo']].map(([k, d]) => (
            <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>
          ))}
        </tbody></table>
      </Modal>
    </div>
  );
}

function NavItem({ to, label, icon: I, collapsed }: { to: string; label: string; icon: any; collapsed: boolean }) {
  const loc = useLocation();
  const active = loc.pathname.startsWith(to);
  return (
    <NavLink to={to} className={cx('nav-item', active && 'active')} title={collapsed ? label : undefined} aria-current={active ? 'page' : undefined}>
      {active && <motion.span layoutId="nav-pill" className="nav-pill" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
      <I size={19} />
      <AnimatePresence initial={false}>{!collapsed && <motion.span initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -6 }} transition={{ duration: 0.15 }}>{label}</motion.span>}</AnimatePresence>
    </NavLink>
  );
}

// ---------- Notificaciones en tiempo real (SSE) ----------
const NOTIF_ICON: Record<string, any> = { ASSIGNED: UserPlus, MENTION: AtSign, COMMENT: MessageSquare, BLOCKED: AlertTriangle, OVERDUE: CalendarClock, TASK_REMINDER: BellRing, TASK_DUE_SOON: Clock, BUDGET: PiggyBank, RECEIPT: ShieldAlert, TIMESHEET: Clock, REVIEW: FileSearch, TEAM: Users };
function Notifications({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [ring, setRing] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => get('/notifications', { limit: 30 }), refetchInterval: 90000 });
  useEffect(() => {
    let es: EventSource | null = null; let retry: any;
    const connect = () => {
      const t = getAccessToken(); if (!t) { retry = setTimeout(connect, 3000); return; }
      es = new EventSource(`/api/v1/notifications/stream?access_token=${encodeURIComponent(t)}`);
      es.addEventListener('notification', (e: MessageEvent) => {
        const n = JSON.parse(e.data);
        qc.invalidateQueries({ queryKey: ['notifications'] });
        setRing((r) => r + 1);
        toast.info(n.title, { body: n.body, action: n.link ? { label: 'Ver', onClick: () => nav(n.link) } : undefined });
        if (n.type === 'BUDGET') qc.invalidateQueries({ queryKey: ['finance-dashboard'] });
      });
      es.onerror = () => { es?.close(); retry = setTimeout(connect, 8000); };
    };
    connect();
    return () => { es?.close(); clearTimeout(retry); };
  }, [qc, toast, nav]);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    setTimeout(() => document.addEventListener('mousedown', h), 0);
    return () => document.removeEventListener('mousedown', h);
  }, [open, setOpen]);
  const unread = q.data?.unread || 0;
  const markAll = async () => { await post('/notifications/read-all'); qc.invalidateQueries({ queryKey: ['notifications'] }); };
  const openItem = async (n: any) => { if (!n.readAt) post(`/notifications/${n.id}/read`).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })); setOpen(false); if (n.link) nav(n.link); };
  return (
    <div ref={ref}>
      <button type="button" className="icon-btn" aria-label={`Notificaciones${unread ? ` (${unread} sin leer)` : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <motion.span key={ring} className={ring ? 'bell-ring' : ''} style={{ display: 'flex' }}><Bell size={20} /></motion.span>
        <AnimatePresence>{unread > 0 && <motion.span className="badge-count" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={{ type: 'spring', stiffness: 600, damping: 20 }}>{unread > 99 ? '99+' : unread}</motion.span>}</AnimatePresence>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div className="notif-panel" role="dialog" aria-label="Notificaciones" initial={{ opacity: 0, scale: 0.94, y: -8 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: -6 }} transition={{ duration: 0.18 }}>
            <div className="row between" style={{ padding: '12px 14px', borderBottom: '1px solid var(--c-border)' }}>
              <b>Notificaciones</b>
              <div className="row">{unread > 0 && <button type="button" className="link small" onClick={markAll}><Check size={13} /> Marcar todas como leídas</button>}
                <button type="button" className="icon-btn" style={{ width: 30, height: 30 }} aria-label="Preferencias de notificaciones" onClick={() => { setOpen(false); nav('/perfil/notificaciones'); }}><Settings size={15} /></button></div>
            </div>
            <div style={{ overflow: 'auto' }}>
              {q.isLoading ? <div style={{ padding: 20, textAlign: 'center' }}><Spinner /></div> : !q.data?.items?.length ? (
                <div className="empty"><div className="empty-art"><Bell size={28} /></div><b>Estás al día</b><span className="small">Aquí verás asignaciones, menciones y alertas.</span></div>
              ) : q.data.items.map((n: any, i: number) => { const I = NOTIF_ICON[n.type] || Bell; return (
                <motion.div key={n.id} className={cx('notif-item', !n.readAt && 'unread')} onClick={() => openItem(n)} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && openItem(n)}
                  initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.025 }}>
                  <span className="notif-icon"><I size={17} /></span>
                  <div className="grow"><div className="bold small">{n.title}</div>{n.body && <div className="xs muted" style={{ marginTop: 2 }}>{n.body}</div>}<div className="xs faint" style={{ marginTop: 4 }}>{timeAgo(n.createdAt)}</div></div>
                </motion.div>
              ); })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ---------- Paleta de comandos / búsqueda global (UC-14) ----------
function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const nav = useNavigate();
  const { can, savePrefs, me } = useAuth();
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const dq = useDebounced(q, 220);
  const search = useQuery({ queryKey: ['search', dq], queryFn: () => get('/search', { q: dq }), enabled: open && dq.trim().length >= 2 });
  useEffect(() => { if (open) { setQ(''); setIdx(0); } }, [open]);
  const actions = useMemo(() => [
    { title: 'Nueva actividad', sub: 'Productividad', icon: Plus, go: '/productividad/actividades?nuevo=1', show: can('productivity:activity:write') },
    { title: 'Registrar gasto', sub: 'Finanzas', icon: Receipt, go: '/finanzas/gastos?nuevo=1', show: true },
    { title: 'Registrar ingreso', sub: 'Finanzas', icon: TrendingUp, go: '/finanzas/ingresos?nuevo=1', show: true },
    { title: 'Mi día', sub: 'Pendientes', icon: ListTodo, go: '/productividad/pendientes', show: true },
    { title: 'Dashboard de productividad', sub: 'Ir a', icon: CheckSquare, go: '/productividad/dashboard', show: true },
    { title: 'Dashboard de finanzas', sub: 'Ir a', icon: CircleDollarSign, go: '/finanzas/dashboard', show: true },
    { title: 'Boletas', sub: 'Ir a', icon: Receipt, go: '/finanzas/boletas', show: true },
    { title: 'Presupuesto', sub: 'Ir a', icon: PiggyBank, go: '/finanzas/presupuesto', show: true },
    { title: 'Registro de tiempo', sub: 'Ir a', icon: Clock, go: '/productividad/tiempo', show: true },
    { title: me?.preferences?.theme === 'dark' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro', sub: 'Preferencias', icon: Laptop, run: () => savePrefs({ theme: me?.preferences?.theme === 'dark' ? 'light' : 'dark' }), show: true },
  ].filter((a) => a.show && (!q || a.title.toLowerCase().includes(q.toLowerCase()))), [q, can, me, savePrefs]);
  const ENT: Record<string, { label: string; icon: any }> = { activity: { label: 'Actividad', icon: CheckSquare }, task: { label: 'Pendiente', icon: ListTodo }, expense: { label: 'Gasto', icon: Receipt }, income: { label: 'Ingreso', icon: TrendingUp } };
  const results = (search.data?.items || []).map((r: any) => ({ title: r.title, sub: ENT[r.entity]?.label, icon: ENT[r.entity]?.icon || Search, go: r.url }));
  const all = [...results, ...actions];
  const choose = (it: any) => { onClose(); if (it.run) it.run(); else nav(it.go); };
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="backdrop" style={{ zIndex: 105 }} onClick={onClose} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.div className="palette" role="dialog" aria-label="Búsqueda global" initial={{ opacity: 0, y: -16, x: '-50%', scale: 0.97 }} animate={{ opacity: 1, y: 0, x: '-50%', scale: 1 }} exit={{ opacity: 0, y: -10, x: '-50%' }} transition={{ type: 'spring', stiffness: 460, damping: 36 }}>
            <div className="palette-input">
              {search.isFetching ? <Spinner size={18} /> : <Search size={18} color="var(--c-text-faint)" />}
              <input autoFocus placeholder="Busca o escribe un comando…" value={q} onChange={(e) => { setQ(e.target.value); setIdx(0); }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, all.length - 1)); }
                  if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
                  if (e.key === 'Enter' && all[idx]) choose(all[idx]);
                  if (e.key === 'Escape') onClose();
                }} aria-activedescendant={`pal-${idx}`} />
              <kbd>Esc</kbd>
            </div>
            <div className="palette-list" role="listbox">
              {results.length > 0 && <div className="menu-label">Resultados</div>}
              {all.map((it: any, i: number) => (
                <React.Fragment key={i}>
                  {i === results.length && <div className="menu-label">Acciones rápidas</div>}
                  <div id={`pal-${i}`} role="option" aria-selected={i === idx} className={cx('palette-item', i === idx && 'active')} onMouseEnter={() => setIdx(i)} onClick={() => choose(it)}>
                    <span className="pi-icon"><it.icon size={16} /></span>
                    <div className="grow"><div className="ellipsis">{it.title}</div><div className="xs muted">{it.sub}</div></div>
                    {i === idx && <kbd>↵</kbd>}
                  </div>
                </React.Fragment>
              ))}
              {dq.length >= 2 && !search.isFetching && !results.length && <div className="xs muted" style={{ padding: '8px 12px' }}>Sin resultados para “{dq}”.</div>}
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

// ---------- Layout de módulo: título + pestañas superiores animadas + transición de páginas ----------
export function ModuleLayout({ title, tabs, right }: { title: string; tabs: { to: string; label: string; icon?: any; show?: boolean; badge?: number }[]; right?: React.ReactNode }) {
  const loc = useLocation();
  const visible = tabs.filter((t) => t.show !== false);
  return (
    <div className="page">
      <div className="module-head">
        <motion.h1 key={title} initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }}>{title}</motion.h1>
        {right}
      </div>
      <nav className="tabs" role="tablist" aria-label={`Secciones de ${title}`}>
        {visible.map((t) => {
          const active = loc.pathname.startsWith(t.to);
          return (
            <NavLink key={t.to} to={t.to} role="tab" aria-selected={active} className={cx('tab', active && 'active')}>
              {t.icon && <t.icon size={16} />}{t.label}{!!t.badge && <span className="badge-count" style={{ background: 'var(--c-warning)', color: '#4a3500' }}>{t.badge}</span>}
              {active && <motion.span layoutId={`tab-underline-${title}`} className="tab-underline" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
            </NavLink>
          );
        })}
      </nav>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={loc.pathname} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}>
          <Outlet />
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
