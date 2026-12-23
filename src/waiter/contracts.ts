import { z } from 'zod';

export const statuses = {
  draft: 'Черновик', sent: 'Передан', addition: 'Дозаказ', failed: 'Ошибка отправки', done: 'Выдан', cancelled: 'Отменен',
} as const;
export type Status = keyof typeof statuses;
export type Id = string;
export type Point = { id: Id; name: string; type: string };
export type Hall = { id: Id; name: string };
export type Table = { id: Id; hall: Id; number: string; seats: number };
export type Group = { id: Id; parent?: Id; name: string; hidden: boolean };
export type Dish = { id: Id; goodId: Id; name: string; group?: Id; price: number; disabled: boolean };
export type Menu = { id: Id; name: string; flat: boolean; dishes: Dish[] };
export type Card = { id: Id; token: string; name: string; percent: number };
export type Summary = {
  id: Id; number: string; table: Id; hall: Id; guests: number; openedAt: string; day: string;
  total: number; status: Status; source: 'mine' | 'cash' | 'other'; ready: boolean; sent: boolean; removable: boolean;
};
export type Line = {
  id?: Id; item?: Id; goodId: Id; name: string; price: number; quantity: number; comment: string;
  gross: number; discount: number; total: number; sent: boolean; uncertain: boolean;
};
export type Order = Summary & {
  menu?: Id; card?: Id; remoteCard: string; lines: Line[]; revision: string; readOnly: boolean;
  remoteEmpty: boolean; firstUncertain: boolean; blockCard: boolean; confirmedBefore: boolean;
  gross: number; discount: number;
};
export type OrderTime = Pick<Summary, 'day' | 'openedAt'>;
export type Workspace = {
  day: string; halls: Hall[]; tables: Table[]; busy: Id[]; menus: Menu[]; groups: Group[]; cards: Card[];
  orders: Summary[]; shiftOrders: Summary[];
  openOrderCounts: Record<Id, number>; tableOrderTimes: Record<Id, OrderTime>; lastHall?: Id;
};

export function shiftBusinessDay(day: string, offset: number) {
  if (!day) return '';
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

export function isOpenOnMap(order: Summary, day: string, yesterday: string) {
  return !!order.day && (order.day === day || order.day === yesterday) && order.status !== 'done' && order.status !== 'cancelled';
}

export const id = z.string().regex(/^[a-f\d]{24}$/i);
export const pointSettings = z.object({
  point: id.optional(), name: z.string().trim().min(1).max(200),
  type: z.enum(['store', 'canteen', 'cafe', 'pickupPoint', 'restaurant', 'other']),
  baseUrl: z.url({ protocol: /^https?$/ }).max(500), token: z.string().trim().max(2048),
  timeout: z.coerce.number().int().min(60).max(2147483),
});
export type PointSettings = z.infer<typeof pointSettings>;
export const editOrder = z.object({
  point: id, order: id.optional(), table: id, guests: z.number().int().positive(), menu: id,
  revision: z.string().max(80).optional(), card: id.optional(), confirmed: z.boolean().optional(),
  lines: z.array(z.object({ id: id.optional(), item: id, quantity: z.number().finite().positive(), comment: z.string().max(500) })).max(500),
});
export type EditOrder = z.infer<typeof editOrder>;
export const money = (value: number) => new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
export const roundMoney = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
export const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, 'ru', { numeric: true });
