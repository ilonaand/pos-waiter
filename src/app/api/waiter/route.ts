import { z } from 'zod';
import { requireSameOrigin } from '@/server/config';
import { publicError } from '@/server/errors';
import { readBody } from '@/server/http';
import { parseInput } from '@/server/validation';
import { editOrder, id, pointSettings } from '@/waiter/contracts';
import { discountInput, discountPrograms, editPoint, pointView, register, saveDiscount, saveStaff, staff, staffInput } from '@/server/waiter/admin';
import { deleteDraft, openTableOrders, orderView, saveOrder, visibleOrder } from '@/server/waiter/orders';
import { clearFirst, openOrder, refreshPoint, sendOrder, workspace } from '@/server/waiter/sync';
import { actorFor, calendarDay, ensureEmployee, oid, pointById, requireAdmin, store, WaiterError } from '@/server/waiter/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'no-store' };
const pointSchema = z.object({ point: id });
const orderAction = pointSchema.extend({ order: id });
const envelope = z.object({ action: z.string().max(40), input: z.unknown() });

async function respond(request: Request, handler: () => Promise<unknown>) {
  try { return Response.json(await handler(), { headers }); }
  catch (error) {
    if (error instanceof WaiterError) return Response.json({ error: error.message }, { status: error.status, headers });
    const failure = publicError(error, request);
    const message = ({ unauthenticated: 'Войдите в приложение.', invalid_input: 'Проверьте заполнение полей.', foreign_origin: 'Откройте приложение заново.',
      database_conflict: 'Общая база POS отклонила запись. Проверьте данные и попробуйте снова.', database_unavailable: 'Общая база POS недоступна.' } as Record<string, string>)[failure.code];
    return Response.json({ error: message ?? 'Не удалось выполнить действие. Попробуйте снова.' }, { status: failure.status, headers });
  }
}
export async function GET(request: Request) {
  return respond(request, async () => {
    const s = await store();
    const actor = await actorFor(s);
    const query = new URL(request.url).searchParams;
    if (query.get('view') === 'staff') return staff(s, actor);
    if (query.get('view') === 'points') {
      const rows = await s.points.find({ disabled: { $ne: true } }).select('name type').sort({ name: 1 }).lean();
      return rows.map((row) => ({ id: String(row._id), name: row.name, type: row.type }));
    }
    const point = await pointById(s, parseInput(id, query.get('point')));
    if (query.get('view') === 'table') {
      const table = parseInput(id, query.get('table'));
      const surface = await s.tables.findById(table).lean();
      if (!surface || !await s.halls.exists({ _id: surface.restaurantHallId, servicePointId: point._id })) throw new WaiterError('Стол не найден.', 404);
      const settings = await s.connections.findOne({ pointId: point._id }).select('logicDate').lean();
      const rows = await s.orders.find({ servicePointId: point._id, 'waiterContext.tableId': surface._id,
        ...openTableOrders(settings?.logicDate ?? calendarDay()),
        $or: [{ orderMode: 'waiter', employeeId: actor.id }, { orderMode: 'cashier' }],
      }).select('_id').lean();
      const lines = await s.lines.find({ orderId: { $in: rows.map(({ _id }) => _id) }, status: { $ne: 'cancelled' } }).select('orderId goodName quantity').sort({ number: 1 }).lean();
      return lines.map((line) => ({ order: String(line.orderId), name: line.goodName, quantity: line.quantity }));
    }
    if (query.get('view') === 'settings') return pointView(s, actor, point);
    if (query.get('view') === 'programs') {
      requireAdmin(actor);
      return (await discountPrograms(s, point)).map((row) => ({ id: String(row._id), name: row.name, percent: row.tierConfig.tiers[0]?.discountPercent ?? 0 }));
    }
    return workspace(s, actor, point);
  });
}
export async function POST(request: Request) {
  return respond(request, async () => {
    requireSameOrigin(request);
    const { action, input } = parseInput(envelope, await readBody(request, 384 * 1024));
    const s = await store();
    if (action === 'register') return register(s, input);
    const actor = await actorFor(s);
    if (action === 'point.save' || action === 'point.test') return editPoint(s, actor, parseInput(pointSettings, input), action === 'point.test');
    if (action === 'staff.save') return saveStaff(s, actor, parseInput(staffInput, input));
    const { point: pointId } = parseInput(pointSchema, input);
    const point = await pointById(s, pointId);
    switch (action) {
      case 'refresh': return refreshPoint(s, actor, point);
      case 'hall': {
        const { hall } = parseInput(z.object({ hall: id }), input);
        if (!await s.halls.exists({ _id: hall, servicePointId: point._id })) throw new WaiterError('Зал не найден.');
        await s.accounts.updateOne({ accountId: oid(actor.account) }, { $set: { [`lastHalls.${pointId}`]: hall } }, { upsert: true });
        return { ok: true };
      }
      case 'open': return openOrder(s, actor, point, parseInput(orderAction, input).order);
      case 'delete': await deleteDraft(s, actor, point, parseInput(orderAction, input).order); return { ok: true };
      case 'recover': return clearFirst(s, actor, point, parseInput(orderAction, input).order);
      case 'send': return sendOrder(s, actor, point, parseInput(editOrder, input));
      case 'save': {
        await ensureEmployee(s, actor);
        const settings = await s.connections.findOne({ pointId: point._id }).select('logicDate').lean();
        const result = await saveOrder(s, actor, point, settings?.logicDate ?? calendarDay(), parseInput(editOrder, input));
        return orderView(s, actor, await visibleOrder(s, actor, point, result.id));
      }
      case 'discount.save': return saveDiscount(s, actor, point, parseInput(discountInput, input));
      default: throw new WaiterError('Неизвестное действие.', 404);
    }
  });
}
