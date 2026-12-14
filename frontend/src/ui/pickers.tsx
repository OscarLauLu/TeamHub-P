import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { useSearchParams } from 'react-router-dom';
import { Check, ChevronDown, Lock, User, Users } from 'lucide-react';
import { useAuth, useDirectory } from '../auth/AuthContext';
import { Avatar, Segmented, Select, cx } from './core';
import { get } from '../lib/api';
import { CatIcon } from '../lib/icons';
import { useClickOutside } from '../lib/hooks';

// ---------- Ámbito financiero (Personal / Equipo) compartido por todas las pestañas de Finanzas ----------
type Scope = { scope: 'PERSONAL' | 'TEAM'; teamId: string | null };
let scopeState: Scope = (() => { try { return JSON.parse(sessionStorage.getItem('th:finScope') || '') as Scope; } catch { return { scope: 'PERSONAL', teamId: null }; } })();
const subs = new Set<() => void>();
const setScopeState = (s: Scope) => { scopeState = s; sessionStorage.setItem('th:finScope', JSON.stringify(s)); subs.forEach((f) => f()); };
export function useFinanceScope() {
  const s = useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => scopeState);
  return { ...s, set: setScopeState, params: s.scope === 'TEAM' && s.teamId ? { scope: 'TEAM', teamId: s.teamId } : { scope: 'PERSONAL' } };
}
export function FinanceScopeSwitch() {
  const { me, can, isAdmin } = useAuth();
  const { scope, teamId, set } = useFinanceScope();
  const [sp] = useSearchParams();
  const teams = (me?.teams || []).filter(() => isAdmin || can('finance:team:write') || can('finance:team:create') || can('finance:read:all'));
  useEffect(() => { // enlaces desde notificaciones: ?scope=TEAM&teamId=...
    if (sp.get('scope') === 'TEAM' && sp.get('teamId')) set({ scope: 'TEAM', teamId: sp.get('teamId') });
  }, [sp, set]);
  useEffect(() => { if (scope === 'TEAM' && !teamId && teams[0]) set({ scope: 'TEAM', teamId: teams[0].id }); }, [scope, teamId, teams, set]);
  if (!teams.length) return <span className="chip outline"><Lock size={12} /> Finanzas personales · solo tú las ves</span>;
  return (
    <div className="row wrap">
      <Segmented id="fin-scope" value={scope} onChange={(v) => set({ scope: v as any, teamId: v === 'TEAM' ? teamId || teams[0]?.id : teamId })}
        options={[{ value: 'PERSONAL', label: 'Personal', icon: <User size={14} /> }, { value: 'TEAM', label: 'Equipo', icon: <Users size={14} /> }]} />
      <AnimatePresence>
        {scope === 'TEAM' && (
          <motion.div initial={{ opacity: 0, width: 0 }} animate={{ opacity: 1, width: 'auto' }} exit={{ opacity: 0, width: 0 }} style={{ overflow: 'hidden' }}>
            <Select value={teamId || ''} onChange={(e) => set({ scope: 'TEAM', teamId: e.target.value })} style={{ height: 36, minWidth: 180 }} aria-label="Equipo">
              {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </motion.div>
        )}
      </AnimatePresence>
      {scope === 'PERSONAL' && <span className="chip outline desktop-only" title="RN-13: tus finanzas personales no se consolidan en dashboards de equipo"><Lock size={12} /> Solo tú las ves</span>}
    </div>
  );
}

// ---------- Selectores ----------
export function TeamSelect({ value, onChange, allowAll, allLabel = 'Todos mis equipos', className, id }: { value: string; onChange: (v: string) => void; allowAll?: boolean; allLabel?: string; className?: string; id?: string }) {
  const { me } = useAuth();
  const dir = useDirectory();
  const teams = me?.roles?.includes('ADMIN') ? dir.teams : me?.teams || [];
  return (
    <Select id={id} value={value || ''} onChange={(e) => onChange(e.target.value)} className={className} aria-label="Equipo">
      {allowAll && <option value="">{allLabel}</option>}
      {teams.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
    </Select>
  );
}
export function UserSelect({ teamId, value, onChange, placeholder = 'Todos', id, className }: { teamId?: string; value: string; onChange: (v: string) => void; placeholder?: string | null; id?: string; className?: string }) {
  const dir = useDirectory();
  const users = dir.membersOf(teamId).filter((u: any) => u.status !== 'INACTIVE');
  return (
    <Select id={id} value={value || ''} onChange={(e) => onChange(e.target.value)} className={className} aria-label="Persona">
      {placeholder !== null && <option value="">{placeholder}</option>}
      {users.map((u: any) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
    </Select>
  );
}
export function MultiUserSelect({ teamId, value, onChange, exclude, id }: { teamId?: string; value: string[]; onChange: (v: string[]) => void; exclude?: string; id?: string }) {
  const dir = useDirectory();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useClickOutside(ref, () => setOpen(false), open);
  const users = dir.membersOf(teamId).filter((u: any) => u.id !== exclude && u.status !== 'INACTIVE');
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button id={id} type="button" className="select" style={{ textAlign: 'left', display: 'flex', alignItems: 'center', gap: 8 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        {value.length ? <><AvatarStack ids={value} max={4} /><span className="small ellipsis">{value.length === 1 ? dir.name(value[0]) : `${value.length} personas`}</span></> : <span className="faint">Sin co-asignados</span>}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div className="menu" style={{ left: 0, right: 0, top: 'calc(100% + 4px)', maxHeight: 240, overflow: 'auto' }} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}>
            {users.length === 0 && <div className="small muted" style={{ padding: 10 }}>No hay más integrantes en el equipo.</div>}
            {users.map((u: any) => {
              const on = value.includes(u.id);
              return (
                <button key={u.id} type="button" className="menu-item" onClick={() => onChange(on ? value.filter((x) => x !== u.id) : [...value, u.id])}>
                  <Avatar name={u.fullName} url={u.avatarUrl} size="sm" /><span className="grow">{u.fullName}</span>{on && <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}><Check size={16} color="var(--c-success)" /></motion.span>}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export function AvatarStack({ ids, max = 3 }: { ids: string[]; max?: number }) {
  const dir = useDirectory();
  return (
    <span className="avatar-stack">
      {ids.slice(0, max).map((id) => <Avatar key={id} name={dir.name(id)} url={dir.byId[id]?.avatarUrl} size="sm" />)}
      {ids.length > max && <span className="avatar sm" style={{ background: 'var(--c-surface-3)', color: 'var(--c-text-muted)' }}>+{ids.length - max}</span>}
    </span>
  );
}

// ---------- Selector de categoría (grilla de íconos con las más usadas primero) ----------
export function useCategories(kind?: 'EXPENSE' | 'INCOME') {
  return useQuery({ queryKey: ['categories', kind], queryFn: () => get('/categories', kind ? { kind } : {}), staleTime: 60000, select: (d: any) => d.items });
}
export function CategoryPicker({ kind, value, onChange, invalid }: { kind: 'EXPENSE' | 'INCOME'; value: string; onChange: (id: string) => void; invalid?: boolean }) {
  const q = useCategories(kind);
  const [all, setAll] = useState(false);
  const cats = q.data || [];
  const parents = useMemo(() => {
    const p = cats.filter((c: any) => !c.parentId);
    const usage = (id: string) => cats.filter((c: any) => c.id === id || c.parentId === id).reduce((a: number, c: any) => a + (c.usage || 0), 0);
    return [...p].sort((a: any, b: any) => usage(b.id) - usage(a.id) || a.sortOrder - b.sortOrder);
  }, [cats]);
  const selected = cats.find((c: any) => c.id === value);
  const parentId = selected?.parentId || selected?.id;
  const subs = cats.filter((c: any) => c.parentId === parentId);
  const shown = all ? parents : parents.slice(0, 8);
  if (q.isLoading) return <div className="cat-grid">{Array.from({ length: 8 }).map((_, i) => <span key={i} className="skeleton" style={{ height: 64, borderRadius: 10 }} />)}</div>;
  return (
    <div className="col gap-3">
      <motion.div className="cat-grid" layout style={invalid ? { outline: '2px solid var(--c-danger)', outlineOffset: 4, borderRadius: 10 } : undefined}>
        {shown.map((c: any) => (
          <motion.button layout key={c.id} type="button" className={cx('cat-tile', parentId === c.id && 'selected')} style={{ ['--cat' as any]: c.color }} onClick={() => onChange(c.id)} aria-pressed={parentId === c.id}>
            <span className="cat-ico"><CatIcon name={c.icon} size={16} /></span>
            <span className="ellipsis" style={{ maxWidth: '100%' }}>{c.name}</span>
          </motion.button>
        ))}
        {parents.length > 8 && (
          <button type="button" className="cat-tile" onClick={() => setAll((a) => !a)}><span className="cat-ico" style={{ background: 'var(--c-text-faint)' }}><ChevronDown size={16} style={{ transform: all ? 'rotate(180deg)' : undefined, transition: 'transform .2s' }} /></span>{all ? 'Menos' : 'Más'}</button>
        )}
      </motion.div>
      <AnimatePresence>
        {subs.length > 0 && (
          <motion.div className="row wrap" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }}>
            <span className="xs muted">Subcategoría:</span>
            {subs.map((s: any) => (
              <button key={s.id} type="button" className={cx('filter-chip', value === s.id && 'on')} style={{ height: 28 }} onClick={() => onChange(value === s.id ? parentId : s.id)}>{s.name}</button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
export function CategoryBadge({ name, color, icon }: { name: string; color: string; icon?: string }) {
  return <span className="cat-badge"><span className="cat-ico" style={{ background: color }}><CatIcon name={icon || 'tag'} size={14} /></span><span className="ellipsis">{name}</span></span>;
}
