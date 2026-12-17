import 'server-only';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { createPinStorageFields } from '@gdmn/user-profile/server';
import { pinSchema } from '@gdmn/user-profile';
import { z } from 'zod';
import { credentialsSchema, parseInput } from '@/server/validation';
import { pinPepper } from '@/server/profile-store';
import { type Card, type PointSettings } from '@/waiter/contracts';
import { catalogSchema, connection, endpoint, ExternalError, requestPos, seal } from './external';
import { audit, created, ensureEmployee, oid, requireAdmin, transaction, WaiterError, type Actor, type Row, type Store } from './store';

const isDuplicate = (error: unknown) => !!error && typeof error === 'object' && 'code' in error && error.code === 11000;
export async function register(s: Store, input: unknown) {
  const { email, password } = parseInput(credentialsSchema, input);
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    await transaction(async (session) => {
      const member = await s.db.Role.findOne({ key: 'member' }).session(session).lean();
      if (!member) throw new WaiterError('Регистрация пока недоступна.', 503);
      const accountId = oid();
      const now = new Date();
      await s.db.User.create([{ _id: accountId, email, passwordHash, roleIds: [member._id], createdAt: now }], { session });
      await s.accounts.create([{ accountId, selfRegisteredAt: now }], { session });
    });
  } catch (error) {
    if (isDuplicate(error)) throw new WaiterError('Учётная запись с этой почтой уже существует.', 409);
    throw error;
  }
  return { ok: true };
}

export async function editPoint(s: Store, actor: Actor, settings: PointSettings, test: boolean) {
  requireAdmin(actor);
  const point = settings.point ? await s.points.findById(settings.point).lean() : null;
  if (settings.point && !point) throw new WaiterError('Точка не найдена.', 404);
  const baseUrl = endpoint(settings.baseUrl);
  const existing = point ? await connection(s, point).catch(() => undefined) : undefined;
  const token = settings.token || existing?.token;
  if (!token || /\s|@/.test(token)) throw new WaiterError('Введите статический ключ, выданный внешней системой.');
  if (!settings.token && existing && baseUrl !== existing.baseUrl) throw new WaiterError('При смене адреса укажите ключ новой внешней системы.');
  if (test) {
    try {
      await requestPos({ baseUrl, token, timeout: settings.timeout }, 'menus/today', catalogSchema);
      return { message: 'Связь установлена. Меню получено.' };
    } catch (error) {
      if (error instanceof ExternalError && error.code === 'NOT_FOUND') return { message: 'Связь установлена. На сегодня нет меню.' };
      throw error;
    }
  }
  await ensureEmployee(s, actor);
  const pointId = point?._id ?? oid();
  const secret = seal(token);
  await transaction(async (session) => {
    const fields = { name: settings.name, type: settings.type, isExternalSyncEnabled: true };
    if (point) await s.points.updateOne({ _id: pointId }, { $set: { ...fields, ...audit(actor.id) } }, { session, runValidators: true });
    else await s.points.create([{ _id: pointId, ...fields, ...created(actor.id) }], { session });
    await s.connections.updateOne({ pointId }, { $set: { baseUrl, secret, timeoutSeconds: settings.timeout }, $unset: { syncedAt: 1 } }, { upsert: true, session, runValidators: true });
  });
  return { id: String(pointId) };
}
export async function pointView(s: Store, actor: Actor, point: Row) {
  requireAdmin(actor);
  const saved = await s.connections.findOne({ pointId: point._id }).select('baseUrl timeoutSeconds').lean();
  return { name: point.name as string, type: point.type as string, baseUrl: saved?.baseUrl ?? point.crmBaseUrl ?? '', timeout: Math.max(60, saved?.timeoutSeconds ?? Math.ceil((point.crmFetchMs ?? 0) / 1000)) };
}

export const staffInput = z.object({ name: z.string().trim().min(1).max(40), code: z.string().trim().min(1).max(50), email: z.string().trim().toLowerCase().max(254), pin: z.string() });
export async function staff(s: Store, actor: Actor) {
  requireAdmin(actor);
  const records = await s.employees.find({ internalCode: { $type: 'string' } }).select('_id name internalCode').sort({ name: 1 }).lean();
  const links = await s.accounts.find({ employeeId: { $in: records.map(({ _id }) => _id) } }).lean();
  const users = await s.db.User.find({ _id: { $in: links.map((link) => link.accountId) } }).select('email pinUpdatedAt').lean();
  return records.map((record) => {
    const link = links.find((item) => String(item.employeeId) === String(record._id));
    const user = users.find((item) => String(item._id) === String(link?.accountId));
    return { id: String(record._id), name: record.name as string, code: record.internalCode as string, email: link?.selfRegisteredAt ? user?.email ?? '' : '', hasPin: !!user?.pinUpdatedAt };
  });
}
export async function saveStaff(s: Store, actor: Actor, input: z.infer<typeof staffInput>) {
  requireAdmin(actor);
  if (input.pin && !pinSchema.safeParse(input.pin).success) throw new WaiterError('ПИН должен состоять из шести цифр.');
  await ensureEmployee(s, actor);
  const pin = input.pin ? { ...await createPinStorageFields(input.pin, pinPepper()), pinUpdatedAt: new Date() } : undefined;
  try {
    await transaction(async (session) => {
      const employee = await s.employees.findOne({ internalCode: input.code }).session(session).lean();
      const oldLink = employee ? await s.accounts.findOne({ employeeId: employee._id }).session(session).lean() : null;
      let account = input.email ? await s.db.User.findOne({ email: input.email }).session(session).lean() : oldLink ? await s.db.User.findById(oldLink.accountId).session(session).lean() : null;
      const existingLink = account ? await s.accounts.findOne({ accountId: account._id }).session(session).lean() : null;
      if (input.email && !existingLink?.selfRegisteredAt) throw new WaiterError('Сотрудник с этой почтой ещё не зарегистрирован. Пусть зарегистрируется или оставьте почту пустой и задайте ПИН.');
      const employeeId = employee?._id ?? existingLink?.employeeId ?? account?._id ?? oid();
      if ((oldLink && account && String(oldLink.accountId) !== String(account._id)) ||
        (existingLink?.employeeId && String(existingLink.employeeId) !== String(employeeId))) throw new WaiterError('Код и учётная запись уже связаны с разными сотрудниками.');
      if (!account) {
        if (!pin) throw new WaiterError('Для сотрудника без учётной записи назначьте ПИН.');
        const member = await s.db.Role.findOne({ key: 'member' }).session(session).lean();
        if (!member) throw new WaiterError('Роль сотрудника не найдена.', 503);
        [account] = await s.db.User.create([{ _id: employeeId, email: `${employeeId}@pin.invalid`, name: input.name, passwordHash: await bcrypt.hash(randomBytes(24).toString('hex'), 12), createdAt: new Date(), roleIds: [member._id], ...pin }], { session });
      } else if (pin) {
        await s.db.User.updateOne({ _id: account._id }, { $set: pin, $unset: { pinFailedAttempts: 1, pinLastFailedAt: 1 } }, { session });
      }
      if (!account) throw new WaiterError('Не удалось создать учётную запись.');
      const doc = await s.employees.findById(employeeId).session(session).lean();
      const values = { name: input.name, internalCode: input.code, ...(pin && { posPinHash: pin.pinHash }) };
      if (doc) await s.employees.updateOne({ _id: employeeId }, { $set: { ...values, ...audit(actor.id) } }, { session, runValidators: true });
      else await s.employees.create([{ _id: employeeId, ...values, email: account.email, password: '!platform-authentication', state: 'active', ...created(actor.id) }], { session });
      await s.accounts.updateOne({ accountId: account._id }, { $set: { employeeId } }, { upsert: true, session });
    });
  } catch (error) {
    if (isDuplicate(error)) throw new WaiterError('Имя, код или ПИН уже используется. Проверьте данные сотрудника.', 409);
    throw error;
  }
  return { message: 'Сотрудник сохранён.' };
}

const scope = (point: Row) => `waiter:${point._id}`;
export async function discountPrograms(s: Store, point: Row, session?: import('mongoose').ClientSession) {
  return s.programs.find({ channelScope: scope(point), isActive: true, programType: 'discount' }).session(session ?? null).sort({ name: 1 }).lean();
}
export async function discountCards(s: Store, point: Row, session?: import('mongoose').ClientSession): Promise<Card[]> {
  const programs = await discountPrograms(s, point, session);
  const byProgram = new Map(programs.map((program) => [program.programId, program]));
  const cards = await s.cards.find({ programId: { $in: programs.map(({ programId }) => programId) }, status: 'active', cardToken: { $type: 'string' } }).session(session ?? null).sort({ cardToken: 1 }).lean();
  return cards.map((card) => ({ id: String(card._id), token: card.cardToken, name: byProgram.get(card.programId)?.name ?? '', percent: byProgram.get(card.programId)?.tierConfig?.tiers?.[0]?.discountPercent ?? 0 }));
}
export const discountInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('program'), name: z.string().trim().min(1).max(120), percent: z.number().min(0).max(100) }),
  z.object({ kind: z.literal('card'), number: z.string().trim().min(1).max(100), program: z.string().regex(/^[a-f\d]{24}$/i) }),
]);
export async function saveDiscount(s: Store, actor: Actor, point: Row, input: z.infer<typeof discountInput>) {
  requireAdmin(actor);
  await ensureEmployee(s, actor);
  if (input.kind === 'program') {
    const fields = { name: input.name, programType: 'discount', isActive: true, channelScope: [scope(point)], schemaVersion: 1,
      tierConfig: { recalcPeriod: 'lifetime', tiers: [{ name: input.name, thresholdAmount: 0, discountPercent: input.percent }] } };
    const old = await s.programs.findOne({ name: input.name, channelScope: scope(point), programType: 'discount' }).lean();
    if (old) await s.programs.updateOne({ _id: old._id }, { $set: { ...fields, ...audit(actor.id) } }, { runValidators: true });
    else await s.programs.create({ ...fields, programId: `waiter-${oid()}`, ...created(actor.id) });
    return { message: 'Программа скидок сохранена.' };
  }
  const program = (await discountPrograms(s, point)).find((row) => String(row._id) === input.program);
  if (!program) throw new WaiterError('Выберите программу скидок этой точки.');
  try {
    await transaction(async (session) => {
      const card = await s.cards.findOne({ cardToken: input.number }).session(session).lean();
      if (card) {
        if (card.programId !== program.programId) throw new WaiterError('Карта с таким номером уже зарегистрирована в другой программе.');
        return;
      }
      const customerId = oid();
      await s.m('pos:customer').create([{ _id: customerId, name: `Гость · ${input.number}`, registeredAt: new Date(), ...created(actor.id) }], { session });
      await s.cards.create([{ accountId: `waiter-${oid()}`, customerId, cardToken: input.number, programId: program.programId, status: 'active', ...created(actor.id) }], { session });
    });
  } catch (error) {
    if (isDuplicate(error)) throw new WaiterError('Карта с таким номером уже зарегистрирована.', 409);
    throw error;
  }
  return { message: 'Карта скидок сохранена.' };
}
