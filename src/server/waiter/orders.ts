import 'server-only';
import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { roundMoney, shiftBusinessDay, type EditOrder, type Line, type Order, type Summary } from '@/waiter/contracts';
import { discountCards } from './admin';
import { activeMenu, audit, created, dateField, dayOf, equals, oid, transaction, WaiterError, type Row, type Store, type Actor } from './store';

export const closed = (row: Row) => ['closed','cancelled'].includes(row.orderStatus) || row.paymentStatus === 'paid' || row.fulfillmentStatus === 'done';
const mine = (row: Row, actor: Actor) => row.orderMode === 'waiter' && equals(row.employeeId, actor.id);
const open = { orderStatus: { $in: ['draft','active'] }, paymentStatus: { $ne: 'paid' }, fulfillmentStatus: { $ne: 'done' } };
export function openTableOrders(day: string) {
  return { ...open, logicDate: { $gte: dateField(shiftBusinessDay(day, -1)), $lt: dateField(shiftBusinessDay(day, 1)) } };
}
const editableError = () => new WaiterError('Этот заказ доступен только для просмотра.', 403);
const inFlight = (exchange?: Row | null) => exchange?.inFlightUntil && exchange.inFlightUntil > new Date();
function summary(row: Row, actor: Actor, hasAddition: boolean): Summary {
  const source = row.orderMode === 'cashier' ? 'cash' : mine(row, actor) ? 'mine' : 'other';
  const status = row.orderStatus === 'cancelled' ? 'cancelled' : closed(row) ? 'done' : row.syncStatus === 'failed' ? 'failed' :
    row.internalCode ? hasAddition ? 'addition' : 'sent' : 'draft';
  return { id: String(row._id), number: row.number, table: String(row.waiterContext?.tableId ?? ''), hall: String(row.waiterContext?.restaurantHallId ?? ''), guests: row.waiterContext?.guestsCount ?? 1,
    openedAt: (row.openedAt ?? row.createdAt)?.toISOString() ?? '', day: dayOf(row.logicDate), total: row.sumWithDiscount, status,
    source, sent: !!row.internalCode, ready: row.fulfillmentStatus === 'ready', removable: status === 'draft' && source === 'mine' };
}
export async function listOrders(s: Store, actor: Actor, point: Row, day: string, tables: string[]) {
  const tableScope = { servicePointId: point._id, 'waiterContext.tableId': { $in: tables.map(oid) } };
  const nextDay = dateField(shiftBusinessDay(day, 1));
  const [orderRows, counts] = await Promise.all([
    s.orders.find({ ...tableScope, $or: [
      { logicDate: { $gte: dateField(day), $lt: nextDay }, orderMode: { $in: ['waiter','cashier'] } },
      { ...open, orderMode: 'waiter', employeeId: actor.id },
      { ...open, orderMode: 'cashier', logicDate: { $lt: nextDay } },
    ] }).sort({ openedAt: -1, createdAt: -1 }).lean(),
    s.orders.aggregate<{ _id: Row['_id']; count: number; hasForeignWaiterOrder: number; logicDate: Date; openedAt?: Date }>([
      { $match: { ...tableScope, ...openTableOrders(day) } },
      { $sort: { openedAt: -1, createdAt: -1, _id: -1 } },
      { $group: {
        _id: '$waiterContext.tableId',
        count: { $sum: 1 },
        logicDate: { $first: '$logicDate' },
        openedAt: { $first: { $ifNull: ['$openedAt', '$createdAt'] } },
        hasForeignWaiterOrder: { $max: { $cond: [
          { $and: [{ $eq: ['$orderMode', 'waiter'] }, { $ne: [{ $ifNull: ['$employeeId', null] }, actor.id] }] },
          1,
          0,
        ] } },
      } },
    ]),
  ]);
  const sentIds = orderRows.filter((row) => row.orderMode === 'waiter' && row.internalCode && !closed(row)).map(({ _id }) => _id);
  const [unsentLines, confirmedAdditions] = await Promise.all([
    s.lines.find({ orderId: { $in: sentIds }, internalCode: null }).select('orderId').lean(),
    s.exchange.find({ orderId: { $in: sentIds }, hasConfirmedAddition: true }).select('orderId').lean(),
  ]);
  const additions = new Set([...unsentLines, ...confirmedAdditions].map(({ orderId }) => String(orderId)));
  const busy = counts.filter(({ hasForeignWaiterOrder }) => hasForeignWaiterOrder === 1).map(({ _id }) => String(_id));
  const openOrderCounts = Object.fromEntries(counts.map(({ _id, count }) => [String(_id), count]));
  const tableOrderTimes = Object.fromEntries(counts.map(({ _id, logicDate, openedAt }) => [String(_id), { day: dayOf(logicDate), openedAt: openedAt?.toISOString() ?? '' }]));
  const summaries = orderRows.map((row) => summary(row, actor, additions.has(String(row._id))));
  return {
    orders: summaries.filter((row) => row.source !== 'other'),
    shiftOrders: summaries.filter((row) => row.day === day),
    busy, openOrderCounts, tableOrderTimes,
  };
}
export async function visibleOrder(s: Store, actor: Actor, point: Row, orderId: string) {
  const row = await s.orders.findOne({ _id: orderId, servicePointId: point._id }).lean();
  if (!row || (!mine(row, actor) && row.orderMode !== 'cashier')) throw new WaiterError('Заказ не найден или недоступен.', 404);
  if (!(await s.halls.exists({ _id: row.waiterContext?.restaurantHallId, servicePointId: point._id })) ||
    !(await s.tables.exists({ _id: row.waiterContext?.tableId, restaurantHallId: row.waiterContext?.restaurantHallId }))) throw new WaiterError('Стол заказа не относится к выбранной точке.', 404);
  return row;
}
export async function orderView(s: Store, actor: Actor, row: Row): Promise<Order> {
  const [entries, exchange] = await Promise.all([s.lines.find({ orderId: row._id }).sort({ number: 1 }).lean(), s.exchange.findOne({ orderId: row._id }).lean()]);
  const pending = new Set((exchange?.pendingIds ?? []).map(String));
  const lines: Line[] = entries.map((line) => ({ id: String(line._id), item: line.priceListLineId ? String(line.priceListLineId) : undefined,
    goodId: String(line.goodId), name: line.goodName, price: line.price, quantity: line.quantity, comment: line.comment ?? '',
    gross: line.sumWithoutDiscount, discount: line.sumDiscount, total: line.sumWithDiscount,
    sent: !!line.internalCode || row.orderMode === 'cashier', uncertain: !line.internalCode && pending.has(String(line._id)),
  }));
  return { ...summary(row, actor, !!exchange?.hasConfirmedAddition || lines.some((line) => !line.sent)), lines, menu: row.priceListId && String(row.priceListId), card: row.loyaltyAccountId && String(row.loyaltyAccountId),
    remoteCard: exchange?.cardSent ?? '', readOnly: !mine(row, actor) || closed(row) || !!inFlight(exchange), remoteEmpty: !!exchange?.remoteEmpty,
    firstUncertain: !!exchange?.firstUncertain && !row.internalCode, blockCard: exchange?.awaitingCard != null, confirmedBefore: !!row.internalCode || row.syncStatus === 'failed',
    revision: exchange?.revision ?? '', gross: row.sumWithoutDiscount, discount: row.sumDiscount };
}

async function readDraftInputs(s: Store, actor: Actor, point: Row, day: string, input: EditOrder, session: ClientSession) {
  const table = await s.tables.findById(input.table).session(session).lean();
  const hall = table && await s.halls.findOne({ _id: table.restaurantHallId, servicePointId: point._id }).session(session).lean();
  if (!table || !hall) throw new WaiterError('Стол не найден в выбранной точке.');
  const cached = await s.connections.findOne({ pointId: point._id }).session(session).lean();
  const list = await s.menus.findOne({ _id: input.menu, ...activeMenu(point._id, day) }).session(session).lean();
  const existing = input.order ? await s.orders.findOne({ _id: input.order, servicePointId: point._id }).session(session).lean() : null;
  if (input.order && (!existing || !mine(existing, actor) || closed(existing))) throw editableError();
  const oldMenu = existing?.priceListId && equals(existing.priceListId, input.menu);
  if ((!list || cached?.catalogMissing) && !oldMenu) throw new WaiterError('На сегодня нет активного меню. Обновите данные.');
  if (existing && (!equals(existing.waiterContext?.tableId, table._id) || existing.waiterContext?.guestsCount !== input.guests)) throw new WaiterError('Стол и количество гостей сохранённого заказа менять нельзя.');
  if (existing?.internalCode && !oldMenu) throw new WaiterError('В переданном заказе нельзя менять меню.');
  if (!existing) {
    // A write to the same table serializes occupancy and number allocation between browser sessions.
    await s.tables.updateOne({ _id: table._id }, { $set: audit(actor.id) }, { session });
  }
  const card = input.card ? (await discountCards(s, point, session)).find(({ id }) => id === input.card) : undefined;
  if (input.card && !card && !equals(existing?.loyaltyAccountId, input.card)) throw new WaiterError('Скидочная карта не найдена в этой точке.');
  return { table, hall, list, existing };
}

export async function saveOrder(s: Store, actor: Actor, point: Row, day: string, input: EditOrder,
  transfer?: { timeout: number }) {
  return transaction(async (session) => {
    const { table, hall, list, existing } = await readDraftInputs(s, actor, point, day, input, session);
    const orderId = existing?._id ?? oid();
    const exchange = existing ? await s.exchange.findOne({ orderId }).session(session).lean() : null;
    if ((exchange?.revision ?? '') !== (input.revision ?? '') || inFlight(exchange)) throw new WaiterError('Заказ уже изменён или передаётся. Откройте его заново.', 409);
    if (exchange?.remoteEmpty && String(existing?.loyaltyAccountId ?? '') !== (input.card ?? '')) {
      throw new WaiterError('Внешняя система вернула пустой состав. Смена карты недоступна до сверки.');
    }
    const oldLines = existing ? await s.lines.find({ orderId }).session(session).lean() : [];
    const oldUnsent = oldLines.filter((line) => !line.internalCode);
    const byId = new Map(oldUnsent.map((line) => [String(line._id), line]));
    const pending = new Set<string>((exchange?.pendingIds ?? []).map(String));
    const retained = new Set<string>();
    const occupied = new Set(oldLines.map((line) => String(line.number)));
    const positions = await s.items.find({ _id: { $in: input.lines.map((line) => oid(line.item)) }, priceListId: input.menu }).session(session).lean();
    const byItem = new Map(positions.map((item) => [String(item._id), item]));
    const goods = await s.goods.find({ _id: { $in: positions.map(({ goodId }) => goodId) } }).session(session).lean();
    const byGood = new Map(goods.map((good) => [String(good._id), good]));
    const draftLines = [];
    const goodKeys = new Set();
    for (const line of input.lines) {
      const previous = line.id ? byId.get(line.id) : undefined;
      if (line.id && (!previous || retained.has(line.id))) throw new WaiterError('Состав заказа изменился. Откройте заказ заново.');
      const item = byItem.get(line.item);
      const good = item && byGood.get(String(item.goodId));
      if (!item || !good || (item.disabled && (!previous || previous.quantity !== line.quantity))) throw new WaiterError('Позиция недоступна в выбранном меню.');
      if (goodKeys.has(String(good._id))) throw new WaiterError('Одинаковые новые блюда объединяются в одну строку.');
      goodKeys.add(String(good._id));
      if (line.id && pending.has(line.id) && (!equals(previous?.priceListLineId, item._id) || previous?.quantity !== line.quantity || (previous.comment ?? '') !== line.comment))
        throw new WaiterError('Спорную позицию можно удалить, но нельзя изменить до сверки.');
      const price = previous?.price ?? item.price;
      const gross = roundMoney(price * line.quantity);
      if (!Number.isFinite(gross)) throw new WaiterError('Количество слишком велико.');
      let index = 1;
      while (occupied.has(String(index))) index++;
      const number = previous?.number ?? String(index);
      occupied.add(number);
      const _id = previous?._id ?? oid();
      retained.add(String(_id));
      const fields = { number, status: 'new', orderId, priceListLineId: item._id, departmentId: item.departmentId, goodId: good._id, goodName: previous?.goodName ?? good.name,
        price, priceSale: price, quantity: line.quantity, vatRate: item.vat ?? 0, taxAmount: 0, sumWithoutDiscount: gross, sumDiscount: 0, sumWithDiscount: gross, comment: line.comment };
      draftLines.push({ _id, fields, previous, good, item });
    }
    const cardRow = input.card ? await s.cards.findById(input.card).session(session).lean() : null;
    const cardToken: string = cardRow?.cardToken ?? '';
    const unresolved = [...pending].filter((id) => retained.has(id)).map(oid);
    let payload: object | undefined;
    let path = 'orders/create';
    const first = !existing?.internalCode;
    if (transfer) {
      if (first && !input.confirmed && existing?.syncStatus !== 'failed') throw new WaiterError('Подтвердите первую передачу заказа.');
      if (exchange?.firstUncertain && first) throw new WaiterError('Проверьте наличие заказа во внешней системе перед повтором.');
      if (exchange?.remoteEmpty) throw new WaiterError('Состав заказа во внешней системе пуст. Разберите заказ во внешней системе.');
      if (unresolved.length) throw new WaiterError('Сверка пока не подтвердила спорные позиции. Проверьте их во внешней системе или удалите их из дозаказа.');
      if (!draftLines.length && (first || cardToken === (exchange?.cardSent ?? ''))) throw new WaiterError('Нет новых позиций или изменений карты для передачи.');
      if (exchange?.awaitingCard != null && cardToken !== (exchange?.cardSent ?? '')) throw new WaiterError('Проверьте во внешней системе, была ли применена смена карты.');
      if (!table.internalCode || !hall.internalCode || !list?.internalCode) throw new WaiterError('У стола или меню нет кода во внешней системе.');
      if (draftLines.some(({ good, item }) => !good.internalCode || !item.internalCode || item.disabled)) throw new WaiterError('В заказе есть позиция, недоступная во внешнем меню.');
      path = first ? 'orders/create' : 'orders/update';
      payload = { mongoOrderId: String(orderId), orderMode: 'waiter', cardToken, ...(actor.code ? { employeeId: actor.code } : {}),
        waiterContext: { restaurantHallId: hall.internalCode, tableId: table.internalCode, guestsCount: input.guests },
        ...(first ? { priceListId: list.internalCode } : { orderid: existing?.internalCode }),
        lines: draftLines.map(({ _id, fields, good, item }) => ({ mongoLineId: String(_id), lineid: '', goodId: good.internalCode, priceListLineId: item.internalCode, goodName: fields.goodName,
          quantity: fields.quantity, price: fields.price, priceSale: fields.priceSale, sumWithoutDiscount: fields.sumWithoutDiscount, sumDiscount: 0,
          sumWithDiscount: fields.sumWithDiscount })),
        // The REST contract does not carry comments; the local line retains them.
      };
    }
    let number = existing?.number;
    if (!existing) {
      const scope = { servicePointId: point._id, 'waiterContext.tableId': table._id };
      const foreignOrder = await s.orders.exists({ ...scope, ...openTableOrders(day), orderMode: 'waiter', employeeId: { $ne: actor.id } }).session(session);
      if (foreignOrder) throw new WaiterError('На столе появился заказ другого официанта.', 409);
      const orders = await s.orders.find({ ...scope, ...open }).session(session).select('number').lean();
      const numbers = new Set(orders.map((row) => row.number));
      let suffix = 1;
      while (numbers.has(`${table.number || '0'}.${suffix}`)) suffix++;
      number = `${table.number || '0'}.${suffix}`;
    }
    if (transfer && first && number.length > 20) throw new WaiterError('Номер заказа слишком длинный для внешней системы.');
    if (payload && first) Object.assign(payload, { number });
    const before = oldUnsent.reduce((sum, line) => sum + line.sumWithoutDiscount, 0);
    const after = draftLines.reduce((sum, line) => sum + line.fields.sumWithoutDiscount, 0);
    const totals = { sumWithoutDiscount: Math.max(0, roundMoney((existing?.sumWithoutDiscount ?? 0) - before + after)),
      sumDiscount: existing?.sumDiscount ?? 0, sumWithDiscount: Math.max(0, roundMoney((existing?.sumWithDiscount ?? 0) - before + after)), taxAmount: existing?.taxAmount ?? 0 };
    const fields = { ...totals, priceListId: oid(input.menu), ...(input.card ? { loyaltyAccountId: oid(input.card) } : {}) };
    if (existing) await s.orders.updateOne({ _id: orderId }, { $set: { ...fields, ...audit(actor.id) }, ...(!input.card ? { $unset: { loyaltyAccountId: 1 } } : {}) }, { session, runValidators: true });
    else await s.orders.create([{ _id: orderId, ...fields, number, orderMode: 'waiter', orderStatus: 'draft', paymentStatus: 'unpaid', fulfillmentStatus: 'new', syncStatus: 'pending', origin: 'waiter-app',
      settlementMode: 'external', employeeId: actor.id, servicePointId: point._id, waiterContext: { restaurantHallId: hall._id, tableId: table._id, guestsCount: input.guests }, openedAt: new Date(), logicDate: dateField(day), ...created(actor.id) }], { session });
    await s.lines.deleteMany({ orderId, internalCode: null, _id: { $nin: [...retained].map(oid) } }, { session });
    for (const line of draftLines) {
      if (line.previous) await s.lines.updateOne({ _id: line._id, internalCode: null }, { $set: { ...line.fields, ...audit(actor.id) } }, { session, runValidators: true });
      else await s.lines.create([{ _id: line._id, ...line.fields, ...created(actor.id) }], { session });
    }
    const revision = randomUUID();
    const exchangeFields = { revision, pendingIds: transfer ? draftLines.map(({ _id }) => _id) : unresolved,
      ...(transfer ? { inFlightUntil: new Date(Date.now() + (transfer.timeout + 30) * 1000), ...(first ? { firstUncertain: true } : {}), ...(cardToken !== (exchange?.cardSent ?? '') ? { awaitingCard: cardToken } : {}) } : {}) };
    await s.exchange.updateOne({ orderId }, { $set: exchangeFields }, { upsert: true, session, runValidators: true });
    return { id: String(orderId), payload, path, first, revision };
  });
}

export async function deleteDraft(s: Store, actor: Actor, point: Row, orderId: string) {
  await transaction(async (session) => {
    const row = await s.orders.findOne({ _id: orderId, servicePointId: point._id }).session(session).lean();
    const exchange = await s.exchange.findOne({ orderId }).session(session).lean();
    if (!row || !mine(row, actor) || !summary(row, actor, false).removable || inFlight(exchange) || exchange?.firstUncertain) throw new WaiterError('Удалить можно только непереданный черновик.', 409);
    await s.lines.deleteMany({ orderId: row._id }, { session });
    await s.exchange.deleteOne({ orderId }, { session });
    await s.orders.deleteOne({ _id: row._id }, { session });
  });
}
