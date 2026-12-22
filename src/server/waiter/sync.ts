import 'server-only';
import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongoose';
import { roundMoney, type EditOrder, type Workspace } from '@/waiter/contracts';
import { discountCards } from './admin';
import { importCatalog, readMenu, readRooms } from './catalog';
import { catalogSchema, connection, ExternalError, orderDetail, orderList, requestPos, seal, type RemoteDetail, type RemoteOrder } from './external';
import { closed, listOrders, orderView, saveOrder, visibleOrder } from './orders';
import { audit, calendarDay, created, dateField, ensureEmployee, equals, oid, transaction, WaiterError, type Actor, type Row, type Store } from './store';

const safeReason = (error: unknown) => error instanceof WaiterError ? error.message : 'Не удалось сохранить данные в общей базе POS.';
const remoteTotals = (remote: RemoteOrder) => ({ sumWithoutDiscount: remote.sumWithoutDiscount, sumDiscount: remote.sumDiscount, sumWithDiscount: remote.sumWithDiscount });
const remoteStatus = (remote: RemoteOrder) => ({ orderStatus: remote.orderStatus, paymentStatus: remote.paymentStatus, fulfillmentStatus: remote.fulfillmentStatus });
const remoteTime = (time?: string) => time && !Number.isNaN(Date.parse(time)) ? new Date(time) : undefined;

export async function workspace(s: Store, actor: Actor, point: Row): Promise<Workspace> {
  const saved = await s.connections.findOne({ pointId: point._id }).lean();
  const day = saved?.logicDate ?? calendarDay();
  const { halls, tables } = await readRooms(s, point);
  const [menu, cards, orders] = await Promise.all([
    readMenu(s, point, day, !!saved?.catalogMissing), discountCards(s, point), listOrders(s, actor, point, day, tables.map(({ id }) => id)),
  ]);
  return { day, halls, tables, ...orders, ...menu, cards, lastHall: actor.lastHalls[String(point._id)] };
}

async function importHead(s: Store, actor: Actor, point: Row, remote: RemoteOrder, day: string, session: ClientSession) {
  if (!remote.waiterContext || !['cashier','waiter'].includes(remote.orderMode)) return;
  const table = await s.tables.findOne({ internalCode: remote.waiterContext.tableId }).session(session).lean();
  const hall = table && await s.halls.findOne({ _id: table.restaurantHallId, servicePointId: point._id }).session(session).lean();
  if (!table || !hall || (remote.waiterContext.restaurantHallId && hall.internalCode !== remote.waiterContext.restaurantHallId)) return;
  const previous = await s.orders.findOne({ internalCode: remote.orderid }).session(session).lean();
  if (previous && !equals(previous.servicePointId, point._id)) throw new WaiterError('Код заказа уже используется другой точкой.');
  if (previous && closed(previous)) return;
  const waiting = await s.orders.findOne({ servicePointId: point._id, 'waiterContext.tableId': table._id, orderMode: 'waiter', internalCode: null, orderStatus: 'draft' }).session(session).select('_id').lean();
  if (!previous && waiting && remote.orderMode === 'waiter' && await s.exchange.exists({ orderId: waiting._id, firstUncertain: true }).session(session)) return;
  const employee = remote.employeeId ? await s.employees.findOne({ internalCode: remote.employeeId }).session(session).lean() : null;
  const menu = remote.priceListId ? await s.menus.findOne({ internalCode: remote.priceListId, servicePointId: point._id }).session(session).lean() : null;
  const local = previous ? await s.lines.find({ orderId: previous._id, internalCode: null }).session(session).lean() : [];
  const localSum = local.reduce((sum, row) => sum + row.sumWithoutDiscount, 0);
  const totals = { ...remoteTotals(remote), sumWithoutDiscount: roundMoney(remote.sumWithoutDiscount + localSum), sumWithDiscount: roundMoney(remote.sumWithDiscount + localSum) };
  const values = { ...totals, ...remoteStatus(remote), ...(previous?.syncStatus === 'failed' ? {} : { syncStatus: 'sent' }),
    number: remote.number, ...(employee && !previous?.employeeId ? { employeeId: employee._id } : {}), ...(menu ? { priceListId: menu._id } : {}),
    waiterContext: { restaurantHallId: hall._id, tableId: table._id, guestsCount: Math.max(1, remote.waiterContext.guestsCount ?? 1) },
    ...(remoteTime(remote.openedAt) ? { openedAt: remoteTime(remote.openedAt) } : {}),
  };
  if (previous) await s.orders.updateOne({ _id: previous._id }, { $set: { ...values, ...audit(actor.id) } }, { session, runValidators: true });
  else await s.orders.create([{ ...values, internalCode: remote.orderid, orderMode: remote.orderMode, origin: 'external-pos', servicePointId: point._id, logicDate: dateField(day), taxAmount: 0, ...created(actor.id) }], { session });
}

async function applyDetail(s: Store, actor: Actor, order: Row, detail: RemoteDetail, initialRevision: string, transfer = false) {
  return transaction(async (session) => {
    const current = await s.orders.findById(order._id).session(session).lean();
    if (!current) throw new WaiterError('Заказ уже удалён.', 409);
    const state = await s.exchange.findOne({ orderId: order._id }).session(session).lean();
    if ((state?.revision ?? '') !== initialRevision || (!transfer && state?.inFlightUntil && state.inFlightUntil > new Date())) {
      throw new WaiterError('Заказ изменился во время обмена. Выполните сверку.', 409);
    }
    if ((current.internalCode && current.internalCode !== detail.order.orderid) || detail.order.orderMode !== current.orderMode) throw new WaiterError('Внешняя система вернула другой заказ.');
    const before = await s.lines.find({ orderId: order._id }).session(session).lean();
    const pending = new Set<string>((state?.pendingIds ?? []).map(String));
    const knownRemote = new Map(before.filter((line) => line.internalCode).map((line) => [line.internalCode as string, line]));
    let complete = detail.lines.length > 0;
    let confirmsAddition = false;
    const returned = new Set<string>();
    let taxAmount = 0;
    const allowedFallback = detail.lines.filter((line) => !knownRemote.has(line.lineid));
    for (const line of detail.lines) {
      const good = await s.goods.findOne({ internalCode: line.goodId }).session(session).lean();
      if (!good) { complete = false; continue; }
      const item = line.priceListLineId && current.priceListId ? await s.items.findOne({ internalCode: line.priceListLineId, priceListId: current.priceListId, goodId: good._id }).session(session).lean() : null;
      let matched = knownRemote.get(line.lineid) ?? before.find((candidate) => !candidate.internalCode && String(candidate._id) === line.mongoLineId && equals(candidate.goodId, good._id));
      if (!matched && !line.mongoLineId && item) {
        const possible = before.filter((candidate) => pending.has(String(candidate._id)) && !returned.has(String(candidate._id)) && equals(candidate.priceListLineId, item._id) && candidate.quantity === line.quantity && candidate.price === line.price);
        const indistinguishable = allowedFallback.filter((row) => row.goodId === line.goodId && row.priceListLineId === line.priceListLineId && row.quantity === line.quantity && row.price === line.price);
        if (possible.length === 1 && indistinguishable.length === 1) matched = possible[0];
      }
      const values = { orderId: order._id, internalCode: line.lineid, number: line.number, status: line.status, goodId: good._id, goodName: line.goodName,
        ...(item && { priceListLineId: item._id, departmentId: item.departmentId }), price: line.price, priceSale: line.priceSale, quantity: line.quantity,
        vatRate: line.vatRate, taxAmount: line.taxAmount, sumWithoutDiscount: line.sumWithoutDiscount, sumDiscount: line.sumDiscount, sumWithDiscount: line.sumWithDiscount,
      };
      taxAmount += line.taxAmount;
      if (matched) {
        const wasPending = pending.delete(String(matched._id));
        if (current.internalCode && wasPending) confirmsAddition = true;
        returned.add(String(matched._id));
        await s.lines.updateOne({ _id: matched._id }, { $set: { ...values, ...audit(actor.id) } }, { session, runValidators: true });
      } else await s.lines.create([{ ...values, ...created(actor.id) }], { session });
    }
    const empty = detail.lines.length === 0;
    const unresolved = pending.size > 0;
    if (complete && !unresolved) {
      await s.lines.deleteMany({ orderId: order._id, internalCode: { $type: 'string', $nin: detail.lines.map(({ lineid }) => lineid) } }, { session });
    }
    const localSum = before.filter((line) => !line.internalCode && !returned.has(String(line._id))).reduce((sum, line) => sum + line.sumWithoutDiscount, 0);
    const totals = complete ? { sumWithoutDiscount: roundMoney(detail.order.sumWithoutDiscount + localSum), sumDiscount: detail.order.sumDiscount,
      sumWithDiscount: roundMoney(detail.order.sumWithDiscount + localSum), taxAmount: roundMoney(taxAmount) } : {};
    const isWaitingForCard = state?.awaitingCard != null && state.awaitingCard !== detail.order.cardToken;
    const remoteCard = !current.loyaltyAccountId && !state?.cardSent && detail.order.cardToken ? await s.cards.findOne({ cardToken: detail.order.cardToken }).session(session).lean() : null;
    await s.orders.updateOne({ _id: order._id }, { $set: { ...totals, ...remoteStatus(detail.order), internalCode: detail.order.orderid,
      number: detail.order.number, syncStatus: unresolved || isWaitingForCard ? 'failed' : 'sent', ...(remoteCard ? { loyaltyAccountId: remoteCard._id } : {}), ...audit(actor.id) } }, { session, runValidators: true });
    await s.exchange.updateOne({ orderId: order._id }, { $set: { revision: state?.revision ?? randomUUID(), cardSent: detail.order.cardToken,
      remoteEmpty: empty, pendingIds: [...pending].map(oid), firstUncertain: false, ...(confirmsAddition ? { hasConfirmedAddition: true } : {}) },
      $unset: { inFlightUntil: 1, ...(!isWaitingForCard ? { awaitingCard: 1 } : {}) } }, { session, upsert: true, runValidators: true });
    return empty ? 'Состав заказа во внешней системе пуст. Передача и смена карты недоступны.' :
      unresolved || !complete ? 'Внешняя система вернула неполный состав. Спорные позиции сохранены; проверьте их во внешней системе.' :
      isWaitingForCard ? 'Внешняя система пока не подтвердила смену карты.' : undefined;
  });
}

async function recoverFirst(s: Store, actor: Actor, point: Row, config: Awaited<ReturnType<typeof connection>>, orders: RemoteOrder[]) {
  const candidates = await s.orders.find({ servicePointId: point._id, orderMode: 'waiter', internalCode: null, orderStatus: 'draft' }).lean();
  const states = await s.exchange.find({ orderId: { $in: candidates.map(({ _id }) => _id) }, firstUncertain: true }).lean();
  for (const state of states) {
    if (state.inFlightUntil && state.inFlightUntil > new Date()) continue;
    const draft = candidates.find((row) => equals(row._id, state.orderId));
    if (!draft) continue;
    const table = await s.tables.findById(draft.waiterContext.tableId).lean();
    const matches = orders.filter((row) => row.orderMode === 'waiter' && row.waiterContext?.tableId === table?.internalCode);
    for (const header of matches) {
      const detail = await requestPos(config, 'orders/get', orderDetail, { orderid: header.orderid });
      if (header.mongoOrderId === String(draft._id) || detail.lines.some((line) => line.mongoLineId && (state.pendingIds ?? []).some((value: unknown) => equals(value, line.mongoLineId)))) {
        await applyDetail(s, actor, draft, detail, state.revision ?? '');
        break;
      }
    }
  }
}

export async function refreshPoint(s: Store, actor: Actor, point: Row) {
  const config = await connection(s, point);
  await ensureEmployee(s, actor);
  const [catalog, orders] = await Promise.allSettled([
    requestPos(config, 'menus/today', catalogSchema), requestPos(config, 'orders/list', orderList),
  ]);
  const menuMissing = catalog.status === 'rejected' && catalog.reason instanceof ExternalError && catalog.reason.code === 'NOT_FOUND';
  const day = orders.status === 'fulfilled' && orders.value.meta?.logicDate || catalog.status === 'fulfilled' && catalog.value.meta?.logicDate ||
    (catalog.status === 'fulfilled' && orders.status === 'fulfilled' ? calendarDay() : config.saved?.logicDate ?? calendarDay());
  let menuResult: string;
  let ordersResult: string;
  let menuOk = menuMissing;
  let ordersOk = false;
  if (catalog.status === 'fulfilled') {
    try {
      const duplicates = await transaction((session) => importCatalog(s, actor, point, catalog.value, day, session));
      menuOk = true;
      menuResult = `Меню обновлено. Повторных строк пропущено: ${duplicates}.`;
    } catch (error) { menuResult = `Меню: ${safeReason(error)}`; }
  } else menuResult = menuMissing ? 'На сегодня нет меню.' : `Меню: ${safeReason(catalog.reason)}`;
  if (orders.status === 'fulfilled') {
    try {
      await recoverFirst(s, actor, point, config, orders.value.orders);
      await transaction(async (session) => {
        for (const order of orders.value.orders) await importHead(s, actor, point, order, day, session);
      });
      ordersOk = true;
      ordersResult = 'Заказы смены обновлены.';
    } catch (error) { ordersResult = `Заказы: ${safeReason(error)}`; }
  } else ordersResult = `Заказы: ${safeReason(orders.reason)}`;
  const ok = menuOk && ordersOk;
  await s.connections.updateOne({ pointId: point._id }, { $set: { logicDate: day, ...(menuOk ? { catalogMissing: menuMissing } : {}), ...(ok ? { syncedAt: new Date() } : {}) },
    ...(!ok ? { $unset: { syncedAt: 1 } } : {}), ...(!config.saved ? { $setOnInsert: { baseUrl: config.baseUrl, secret: seal(config.token), timeoutSeconds: config.timeout } } : {}) }, { upsert: true, runValidators: true });
  return { ok, message: `${menuResult} ${ordersResult}` };
}

async function cancelMissing(s: Store, actor: Actor, row: Row) {
  await s.orders.updateOne({ _id: row._id, internalCode: row.internalCode }, { $set: { orderStatus: 'cancelled', ...audit(actor.id) } }, { runValidators: true });
}
export async function openOrder(s: Store, actor: Actor, point: Row, id: string) {
  let row = await visibleOrder(s, actor, point, id);
  let message: string | undefined;
  const state = await s.exchange.findOne({ orderId: row._id }).lean();
  if (row.internalCode && row.orderStatus !== 'cancelled' && !(state?.inFlightUntil && state.inFlightUntil > new Date())) {
    try {
      const config = await connection(s, point);
      await ensureEmployee(s, actor);
      const detail = await requestPos(config, 'orders/get', orderDetail, { orderid: row.internalCode });
      message = await applyDetail(s, actor, row, detail, state?.revision ?? '');
    } catch (error) {
      if (error instanceof ExternalError && error.code === 'NOT_FOUND') {
        await cancelMissing(s, actor, row);
        const refreshed = await refreshPoint(s, actor, point).catch(() => undefined);
        message = `Заказ не найден во внешней системе и помечен отменённым.${refreshed ? ' ' + refreshed.message : ''}`;
      } else message = `Сверка недоступна. Показан сохранённый состав. ${safeReason(error)}`;
    }
    row = await visibleOrder(s, actor, point, id);
  }
  return { order: await orderView(s, actor, row), message };
}

export async function sendOrder(s: Store, actor: Actor, point: Row, input: EditOrder) {
  if (!input.order && !input.lines.length) throw new WaiterError('Добавьте блюда для передачи заказа.');
  const existing = input.order ? await visibleOrder(s, actor, point, input.order) : null;
  if (existing && (closed(existing) || existing.orderMode !== 'waiter')) throw new WaiterError('Заказ доступен только для просмотра.', 403);
  await ensureEmployee(s, actor);
  let config = await connection(s, point);
  if (!config.saved?.syncedAt || Date.now() - new Date(config.saved.syncedAt).valueOf() > 300_000) {
    const refresh = await refreshPoint(s, actor, point);
    if (!refresh.ok) throw new WaiterError(`Передача пока недоступна. ${refresh.message}`);
    config = await connection(s, point);
  }
  if (existing?.internalCode) {
    try {
      const detail = await requestPos(config, 'orders/get', orderDetail, { orderid: existing.internalCode });
      await applyDetail(s, actor, existing, detail, input.revision ?? '');
    } catch (error) {
      if (error instanceof ExternalError && error.code === 'NOT_FOUND') { await cancelMissing(s, actor, existing); throw new WaiterError('Заказ больше не найден во внешней системе и помечен отменённым.'); }
      throw error;
    }
  }
  const saved = await saveOrder(s, actor, point, config.saved?.logicDate ?? calendarDay(), input, { timeout: config.timeout });
  const row = await visibleOrder(s, actor, point, saved.id);
  let message: string;
  let ok = false;
  try {
    const detail = await requestPos(config, saved.path, orderDetail, undefined, saved.payload);
    const warning = await applyDetail(s, actor, row, detail, saved.revision, true);
    message = warning ?? 'Заказ передан в работу.';
    ok = !warning;
  } catch (error) {
    const known = error instanceof ExternalError && !error.uncertain;
    if (error instanceof ExternalError && error.code === 'NOT_FOUND' && !saved.first) await cancelMissing(s, actor, row);
    await transaction(async (session) => {
      await s.orders.updateOne({ _id: row._id }, { $set: { syncStatus: 'failed', ...audit(actor.id) } }, { session });
      await s.exchange.updateOne({ orderId: row._id, revision: saved.revision }, { $unset: { inFlightUntil: 1, ...(known ? { pendingIds: 1, awaitingCard: 1, firstUncertain: 1 } : {}) } }, { session });
    });
    message = `Заказ сохранён. ${safeReason(error)}`;
    if (!known && !saved.first) {
      const reconciled = await openOrder(s, actor, point, saved.id);
      const { order } = reconciled;
      if (!order.blockCard && order.lines.every((line) => line.sent) && (order.status === 'sent' || order.status === 'addition')) {
        return { ...reconciled, ok: true, message: 'Передача подтверждена сверкой.' };
      }
    }
  }
  return { order: await orderView(s, actor, await visibleOrder(s, actor, point, saved.id)), message, ok };
}

export async function clearFirst(s: Store, actor: Actor, point: Row, id: string) {
  await transaction(async (session) => {
    const order = await s.orders.findOne({ _id: id, servicePointId: point._id, employeeId: actor.id, orderMode: 'waiter', orderStatus: 'draft', internalCode: null }).session(session).lean();
    const state = order && await s.exchange.findOne({ orderId: order._id }).session(session).lean();
    if (!order || !state?.firstUncertain || state.inFlightUntil > new Date()) throw new WaiterError('Повтор первой передачи сейчас недоступен.');
    await s.exchange.updateOne({ _id: state._id }, { $set: { firstUncertain: false, revision: randomUUID() }, $unset: { awaitingCard: 1, pendingIds: 1 } }, { session });
  });
  return orderView(s, actor, await visibleOrder(s, actor, point, id));
}
