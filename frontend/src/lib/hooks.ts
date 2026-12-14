import { useCallback, useEffect, useRef, useState } from 'react';

/** Estado persistido en sessionStorage (filtros que se recuerdan durante la sesión, RF-022). */
export function useSessionState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(() => {
    try { const s = sessionStorage.getItem(`th:${key}`); return s ? { ...(initial as any), ...JSON.parse(s) } : initial; } catch { return initial; }
  });
  useEffect(() => { try { sessionStorage.setItem(`th:${key}`, JSON.stringify(v)); } catch { /* ignore */ } }, [key, v]);
  return [v, setV];
}

export function useDebounced<T>(value: T, ms = 300) {
  const [d, setD] = useState(value);
  useEffect(() => { const t = setTimeout(() => setD(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return d;
}

export function useHotkey(combo: string, fn: (e: KeyboardEvent) => void, deps: any[] = []) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = /INPUT|TEXTAREA|SELECT/.test(target?.tagName) || target?.isContentEditable;
      const parts = combo.toLowerCase().split('+');
      const key = parts.pop();
      const mod = parts.includes('mod');
      if (mod && !(e.ctrlKey || e.metaKey)) return;
      if (!mod && (e.ctrlKey || e.metaKey || e.altKey)) return;
      if (!mod && typing && key !== 'escape') return;
      if (e.key.toLowerCase() === key || (key === '?' && e.key === '?')) { e.preventDefault(); fn(e); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function useClickOutside(ref: React.RefObject<HTMLElement>, fn: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) fn(); };
    const t = setTimeout(() => document.addEventListener('mousedown', h), 0);
    return () => { clearTimeout(t); document.removeEventListener('mousedown', h); };
  }, [ref, fn, active]);
}

/** Cuenta animada para KPIs (respeta prefers-reduced-motion). */
export function useCountUp(target: number, duration = 900) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (!Number.isFinite(target)) { setV(target); return; }
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.reduceMotion === 'true';
    if (reduce) { setV(target); from.current = target; return; }
    const start = performance.now(); const a = from.current;
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / duration);
      const e = 1 - Math.pow(1 - p, 3);
      setV(a + (target - a) * e);
      if (p < 1) raf = requestAnimationFrame(tick); else from.current = target;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return v;
}

export function useMedia(q: string) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const mq = window.matchMedia(q); const h = () => setM(mq.matches); mq.addEventListener('change', h); return () => mq.removeEventListener('change', h); }, [q]);
  return m;
}

export function useToggle(init = false): [boolean, () => void, (v: boolean) => void] {
  const [v, setV] = useState(init);
  return [v, useCallback(() => setV((x) => !x), []), setV];
}
