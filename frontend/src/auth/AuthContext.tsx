import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, get, onSessionLost, patch, post, refreshSession, setAccessToken, getAccessToken } from '../lib/api';
import { Modal } from '../ui/overlay';
import { Button } from '../ui/core';
import { Clock } from 'lucide-react';

export type Me = { id: string; email: string; fullName: string; jobTitle?: string; avatarUrl?: string; status: string; roles: string[]; permissions: string[]; leadTeams: string[]; teams: { id: string; name: string; leaderId: string }[]; preferences: any };
type Claims = { sub: string; perms: string[]; roles: string[]; teams: string[]; leadTeams: string[]; sid?: string };
type LoginResult = { mfaRequired?: boolean; mfaToken?: string; passwordExpired?: boolean; mfaSetupRequired?: boolean };
type Ctx = {
  status: 'loading' | 'anon' | 'auth'; me: Me | null; claims: Claims | null; settings: any;
  login: (email: string, password: string, remember: boolean) => Promise<LoginResult>;
  completeMfa: (mfaToken: string, code: string) => Promise<LoginResult>;
  adoptSession: (data: any) => Promise<void>;
  logout: (opts?: { all?: boolean; reason?: string }) => Promise<void>;
  reload: () => Promise<void>;
  can: (perm: string) => boolean; isAdmin: boolean; leads: (teamId?: string) => boolean;
  requirement: null | 'password' | 'mfa'; clearRequirement: () => void;
  savePrefs: (p: any) => Promise<void>; logoutReason: string | null;
};
const AuthCtx = createContext<Ctx>(null as any);
export const useAuth = () => useContext(AuthCtx);

const decode = (t: string): Claims => JSON.parse(decodeURIComponent(escape(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))));

export function applyTheme(theme: string = 'system', reduceMotion = false) {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.reduceMotion = String(!!reduceMotion);
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<Ctx['status']>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [claims, setClaims] = useState<Claims | null>(null);
  const [requirement, setRequirement] = useState<Ctx['requirement']>(null);
  const [idleMinutes, setIdleMinutes] = useState(30);
  const [logoutReason, setLogoutReason] = useState<string | null>(null);
  const qc = useQueryClient();

  const settingsQ = useQuery({ queryKey: ['settings'], queryFn: () => get('/settings'), enabled: status === 'auth', staleTime: 300000 });

  const loadMe = useCallback(async () => {
    const m = await get<Me>('/me');
    setMe(m);
    const t = getAccessToken(); if (t) setClaims(decode(t));
    applyTheme(m.preferences?.theme, m.preferences?.reduceMotion);
    setStatus('auth');
  }, []);

  const adoptSession = useCallback(async (data: any) => {
    setAccessToken(data.accessToken);
    if (data.idleTimeoutMinutes) setIdleMinutes(data.idleTimeoutMinutes);
    setRequirement(data.passwordExpired ? 'password' : data.mfaSetupRequired ? 'mfa' : null);
    setLogoutReason(null);
    await loadMe();
  }, [loadMe]);

  useEffect(() => {
    applyTheme('system');
    refreshSession().then(async (d) => { if (d) { if (d.idleTimeoutMinutes) setIdleMinutes(d.idleTimeoutMinutes); await loadMe(); } else setStatus('anon'); }).catch(() => setStatus('anon'));
  }, [loadMe]);

  const logout = useCallback(async ({ all = false, reason }: { all?: boolean; reason?: string } = {}) => {
    try { await fetch('/api/v1/auth/logout', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'x-requested-with': 'teamhub' }, body: JSON.stringify({ all }) }); } catch { /* ignore */ }
    setAccessToken(null); setMe(null); setClaims(null); setStatus('anon'); qc.clear();
    setLogoutReason(reason || null);
  }, [qc]);

  useEffect(() => onSessionLost(() => { if (status === 'auth') logout({ reason: 'Tu sesión expiró. Vuelve a ingresar.' }); }), [logout, status]);

  const login = useCallback(async (email: string, password: string, remember: boolean) => {
    const d = await post('/auth/login', { email, password, remember });
    if (d.mfaRequired) return d;
    await adoptSession(d);
    return d;
  }, [adoptSession]);
  const completeMfa = useCallback(async (mfaToken: string, code: string) => { const d = await post('/auth/mfa/challenge', { mfaToken, code }); await adoptSession(d); return d; }, [adoptSession]);
  const reload = useCallback(async () => { const d = await refreshSession(); if (d) await loadMe(); }, [loadMe]);
  const savePrefs = useCallback(async (p: any) => {
    const prefs = await patch('/me/preferences', p);
    setMe((m) => (m ? { ...m, preferences: prefs } : m));
    applyTheme(prefs.theme, prefs.reduceMotion);
  }, []);

  // ---------- Cierre por inactividad (RF-004) con aviso 60 s antes ----------
  const [warn, setWarn] = useState(false);
  const [left, setLeft] = useState(60);
  const last = useRef(Date.now());
  useEffect(() => {
    if (status !== 'auth') return;
    const bump = () => { last.current = Date.now(); };
    const evs = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const t = setInterval(() => {
      const remain = idleMinutes * 60 - (Date.now() - last.current) / 1000;
      if (remain <= 0) { setWarn(false); logout({ reason: `Cerramos tu sesión tras ${idleMinutes} minutos de inactividad.` }); }
      else if (remain <= 60) { setWarn(true); setLeft(Math.ceil(remain)); }
      else setWarn(false);
    }, 1000);
    return () => { evs.forEach((e) => window.removeEventListener(e, bump)); clearInterval(t); };
  }, [status, idleMinutes, logout]);

  const value = useMemo<Ctx>(() => {
    const isAdmin = !!claims?.roles?.includes('ADMIN');
    return {
      status, me, claims, settings: settingsQ.data || {}, login, completeMfa, adoptSession, logout, reload, logoutReason,
      can: (p) => isAdmin || !!claims?.perms?.includes(p), isAdmin,
      leads: (teamId) => isAdmin || (teamId ? !!claims?.leadTeams?.includes(teamId) : !!claims?.leadTeams?.length),
      requirement, clearRequirement: () => setRequirement(null), savePrefs,
    };
  }, [status, me, claims, settingsQ.data, login, completeMfa, adoptSession, logout, reload, requirement, savePrefs, logoutReason]);

  return (
    <AuthCtx.Provider value={value}>
      {children}
      <Modal open={warn} onClose={() => { last.current = Date.now(); setWarn(false); }} title="¿Sigues ahí?" icon={<Clock size={22} color="var(--c-warning-ink)" />}
        footer={<><Button variant="subtle" onClick={() => logout()}>Cerrar sesión</Button><Button variant="primary" onClick={() => { last.current = Date.now(); setWarn(false); api('/me').catch(() => {}); }}>Seguir conectado</Button></>}>
        <p className="muted">Por seguridad cerraremos tu sesión en <b className="num">{left}</b> segundos por inactividad.</p>
      </Modal>
    </AuthCtx.Provider>
  );
}

// ---------- Directorio (nombres, avatares y equipos) ----------
export function useDirectory() {
  const { status } = useAuth();
  const q = useQuery({ queryKey: ['directory'], queryFn: () => get('/directory'), enabled: status === 'auth', staleTime: 60000 });
  return useMemo(() => {
    const users = q.data?.users || [];
    const teams = q.data?.teams || [];
    const byId: Record<string, any> = Object.fromEntries(users.map((u: any) => [u.id, u]));
    const teamById: Record<string, any> = Object.fromEntries(teams.map((t: any) => [t.id, t]));
    return { users, teams, byId, teamById, name: (id?: string) => (id && byId[id]?.fullName) || '—', loading: q.isLoading, membersOf: (teamId?: string) => (teamId ? users.filter((u: any) => u.teamIds?.includes(teamId)) : users) };
  }, [q.data, q.isLoading]);
}
