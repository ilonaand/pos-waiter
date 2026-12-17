import 'server-only';
import { Types, type ClientSession, type QueryFilter } from 'mongoose';
import { getDatabase, startDatabaseSession } from '@/server/database';
import { requireCurrentUser } from '@/server/identity';
import { AppError } from '@/server/errors';

// The runtime resolves each installed entity by name. Shared POS rows have different shapes.
export type Row = { _id: Types.ObjectId; [field: string]: any };
export type Store = Awaited<ReturnType<typeof store>>;
export type Actor = { id: Types.ObjectId; account: string; name: string; admin: boolean; code?: string; lastHalls: Record<string, string> };
export class WaiterError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export const oid = (id?: string) => new Types.ObjectId(id);
export const equals = (a: unknown, b: unknown) => String(a) === String(b);
export const audit = (actor: Types.ObjectId) => ({ updatedBy: actor, updatedAt: new Date() });
export const created = (actor: Types.ObjectId) => ({ createdBy: actor, createdAt: new Date(), ...audit(actor) });
export function calendarDay() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export const dateField = (day: string) => new Date(`${day}T00:00:00.000Z`);
export const dayOf = (date?: Date) => date?.toISOString().slice(0, 10) ?? '';
export async function transaction<T>(run: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await startDatabaseSession();
  try { return await session.withTransaction(() => run(session)); }
  finally { await session.endSession(); }
}
export async function store() {
  const db = await getDatabase();
  const m = (name: string) => db.entity<Row>(name);
  return {
    db, m, accounts: m('waiter:AccountLink'), employees: m('sys:User'), points: m('pos:servicePoint'),
    connections: m('waiter:PointConnection'), halls: m('pos:restaurantHall'), tables: m('pos:restaurantTable'),
    menus: m('pos:priceList'), items: m('pos:priceListLine'), goods: m('sys-ref:Good'), groups: m('sys-ref:GoodGroup'),
    orders: m('pos:order'), lines: m('pos:orderLine'), exchange: m('waiter:OrderExchange'),
    cards: m('pos:loyaltyAccount'), programs: m('pos:loyaltyProgram'),
  };
}
export async function primaryAdmin(s: Store) {
  const records = await s.accounts.find({ selfRegisteredAt: { $exists: true } }).sort({ selfRegisteredAt: 1, _id: 1 }).select('accountId').lean();
  const users = await s.db.User.find({ _id: { $in: records.map((r) => r.accountId) } }).select('_id').lean();
  const existing = new Set(users.map((user) => String(user._id)));
  return records.find(({ accountId }) => existing.has(String(accountId)))?.accountId;
}
export async function actorFor(s: Store): Promise<Actor> {
  const principal = await requireCurrentUser();
  const [account, link, administrator] = await Promise.all([
    s.db.User.findById(principal.id).select('name email').lean(),
    s.accounts.findOne({ accountId: principal.id }).lean(),
    primaryAdmin(s),
  ]);
  if (!account) throw new AppError('unauthenticated', 401);
  const id = link?.employeeId ?? account._id;
  const employee = await s.employees.findById(id).select('name internalCode posDisabled').lean();
  if (employee?.posDisabled) throw new WaiterError('Доступ сотрудника к POS отключён.', 403);
  const name = employee?.name || account.name || account.email.split('@')[0];
  return { id, account: principal.id, name, admin: equals(administrator, account._id), code: employee?.internalCode, lastHalls: link?.lastHalls ?? {} };
}
export async function ensureEmployee(s: Store, actor: Actor) {
  if (await s.employees.exists({ _id: actor.id })) return;
  await s.employees.updateOne({ _id: actor.id }, { $setOnInsert: { name: `${actor.name.slice(0, 22)} · ${String(actor.id).slice(-10)}`, email: `${actor.id}@accounts.invalid`, password: '!platform-authentication', state: 'active', ...created(actor.id) } }, { upsert: true, runValidators: true });
}
export function requireAdmin(actor: Actor) {
  if (!actor.admin) throw new WaiterError('Настройки доступны администратору точки.', 403);
}
export async function pointById(s: Store, point: string) {
  const record = await s.points.findOne({ _id: point, disabled: { $ne: true } }).lean();
  if (!record) throw new WaiterError('Точка обслуживания не найдена.', 404);
  return record;
}
export function activeMenu(point: Types.ObjectId, day: string): QueryFilter<Row> {
  return { servicePointId: point, disabled: { $ne: true }, fromDate: { $lte: dateField(day) }, $or: [{ toDate: null }, { toDate: { $gte: dateField(day) } }] };
}
