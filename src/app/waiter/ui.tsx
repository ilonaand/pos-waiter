'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { statuses, type Summary } from '@/waiter/contracts';

const icons = {
  map: 'M3 3h7v7H3z M14 3h7v4h-7z M14 11h7v10h-7z M3 14h7v7H3z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
  refresh: 'M20 7v5h-5M4 17v-5h5M6 8a7 7 0 0 1 12-2l2 6M4 12l2 6a7 7 0 0 0 12-2',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21v-2a8 5 0 0 1 16 0v2',
  gear: 'M9 3h6l1 3 3 1 2 4-2 3v4l-4 3-3-1-3 1-4-3v-4l-2-3 2-4 3-1zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  arrow: 'm14 6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  search: 'M15 15l5 5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  guests: 'M15 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM6 20v-2a6 4 0 0 1 12 0v2',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  card: 'M3 5h18v14H3z M3 10h18M7 15h3',
  send: 'm2 4 20 8-20 8 4-8-4-8zM6 12h15',
  close: 'm6 6 12 12M18 6 6 18',
  moon: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z',
  sun: 'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  check: 'm4 12 5 5L20 6',
} as const;
export function Icon({ name, size = 18 }: { name: keyof typeof icons; size?: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}
export function StatusTag({ order }: { order: Summary }) {
  return <span className={`w-status w-${order.ready && order.status === 'sent' ? 'ready' : order.status}`}><i />{order.ready && order.status === 'sent' ? 'Готов к выдаче' : statuses[order.status]}</span>;
}
export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="w-modal" aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <div className="w-row w-between"><h2>{title}</h2><button className="w-icon" aria-label="Закрыть" onClick={onClose}><Icon name="close" /></button></div>
    {children}
  </dialog>;
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="w-empty"><div className="w-empty-icon"><Icon name="map" size={24} /></div><h2>{title}</h2>{children && <p>{children}</p>}</div>;
}
export function elapsed(date: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - new Date(date).valueOf()) / 60_000));
  if (!Number.isFinite(minutes)) return '—';
  return minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}
export const clock = (value: string) => value ? new Date(value).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—';
export const shortDate = (value: string) => value ? new Date(`${value}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '—';
