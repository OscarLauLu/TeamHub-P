import React, { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, ScrollText, Search } from 'lucide-react';
import { Button, Chip, Empty, Input, Select, SkeletonRows } from '../../ui/core';
import { useDebounced } from '../../lib/hooks';
import { get } from '../../lib/api';
import { dateTime } from '../../lib/format';

const SERVICES = ['auth', 'user', 'productivity', 'finance', 'document', 'analytics'];
const TONE: Record<string, string> = { CREATE: 'ok', UPDATE: 'info', DELETE: 'bad', VOID: 'bad', LOGIN: 'neutral', LOCKED: 'bad', TOKEN_REUSE: 'bad', DOWNLOAD: 'neutral' };

/** Consulta de auditoría central (UC-12). */
export default function AdminAudit() {
  const [f, setF] = useState({ service: '', entity: '', from: '', to: '', q: '' });
  const dq = useDebounced(f.q, 300);
  const [open, setOpen] = useState<number | null>(null);
  const q = useInfiniteQuery({ queryKey: ['audit', { ...f, q: dq }], initialPageParam: '', queryFn: ({ pageParam }) => get('/audit', { ...f, q: dq, cursor: pageParam || undefined, limit: 50 }), getNextPageParam: (l: any) => l.nextCursor || undefined });
  const items = q.data?.pages.flatMap((p: any) => p.items) || [];
  return (
    <div>
      <div className="toolbar">
        <div className="input-group" style={{ minWidth: 220 }}><span className="input-icon"><Search size={15} /></span><Input value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Actor, acción o id" style={{ height: 34 }} aria-label="Buscar" /></div>
        <Select value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} aria-label="Servicio"><option value="">Servicio: todos</option>{SERVICES.map((s) => <option key={s}>{s}</option>)}</Select>
        <Input value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })} placeholder="Entidad (activity, transaction…)" style={{ width: 210 }} aria-label="Entidad" />
        <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="Desde" />
        <Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} aria-label="Hasta" />
      </div>
      <div className="card pad-0">
        {q.isLoading ? <div style={{ padding: 16 }}><SkeletonRows rows={10} h={36} /></div> : !items.length ? <Empty icon={<ScrollText size={26} />} title="Sin eventos" /> : (
          <table className="table responsive"><thead><tr><th>Fecha</th><th>Actor</th><th>Servicio</th><th>Entidad</th><th>Acción</th><th>IP</th><th /></tr></thead>
            <tbody>{items.map((a: any) => (
              <React.Fragment key={a.id}>
                <tr className="clickable" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  <td data-label="Fecha" className="small">{dateTime(a.at)}</td><td data-label="Actor" className="small bold">{a.actorName || (a.actorId ? a.actorId.slice(0, 8) : 'Sistema')}</td>
                  <td data-label="Servicio"><Chip sm tone="outline">{a.service}</Chip></td><td data-label="Entidad" className="small">{a.entity} <span className="faint xs">{a.entityId?.slice(0, 12)}</span></td>
                  <td data-label="Acción"><Chip sm tone={TONE[a.action] || 'neutral'}>{a.action}</Chip></td><td data-label="IP" className="xs muted">{a.ip}</td>
                  <td>{a.diff && <ChevronDown size={15} style={{ transform: open === a.id ? 'rotate(180deg)' : undefined, transition: 'transform .2s' }} />}</td>
                </tr>
                <AnimatePresence>{open === a.id && a.diff && (
                  <tr key={`${a.id}-d`}><td colSpan={7} style={{ background: 'var(--c-surface-2)' }}><motion.pre initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap', overflow: 'hidden' }}>{JSON.stringify(a.diff, null, 2)}</motion.pre></td></tr>
                )}</AnimatePresence>
              </React.Fragment>
            ))}</tbody></table>
        )}
        {q.hasNextPage && <div style={{ textAlign: 'center', padding: 12 }}><Button loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>Cargar más</Button></div>}
      </div>
    </div>
  );
}
