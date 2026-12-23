import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type IncomingLine = { mongoLineId: string; goodId: string; goodName: string; priceListLineId: string; price: number; quantity: number };
const day = '2026-12-17';
export async function posFixture({ secondHall = false } = {}) {
  const requests: { path: string; items?: number; quantities?: number[]; card?: string }[] = [];
  const token = 'fixture-token-1729';
  const code = 'fixture-restaurant-41';
  let shiftDay = day;
  let blockList = false;
  let loseAddition = false;
  let menuTotal = 100;
  let counter = 0;
  let card = '';
  let current: { order: ReturnType<typeof head>; lines: ReturnType<typeof line>[] } | undefined;
  function head(id: string, number: string, mode: 'waiter' | 'cashier', table: string, gross: number, discount: number, guestsCount: number) {
    return { orderid: id, number, orderMode: mode, orderStatus: 'active', paymentStatus: 'unpaid', fulfillmentStatus: 'in_progress', priceListId: '5', cardToken: mode === 'waiter' ? card : '',
      waiterContext: { restaurantHallId: '17', tableId: table, guestsCount }, openedAt: `${day}T12:45:00`, sumWithoutDiscount: gross, sumDiscount: discount, sumWithDiscount: gross - discount };
  }
  function line(input: IncomingLine, index: number, withCard: boolean) {
    const sum = input.price * input.quantity;
    const discount = withCard ? Math.round(sum * 5) / 100 : 0;
    return { ...input, lineid: `line-${index}`, number: String(index), status: 'in_progress', priceSale: input.price * (withCard ? .95 : 1), vatRate: 0, taxAmount: 0,
      sumWithoutDiscount: sum, sumDiscount: discount, sumWithDiscount: sum - discount };
  }
  const cash = { order: head('cash-41', 'К-41', 'cashier', '13', 40, 0, 1), lines: [line({ mongoLineId: '', goodId: '20', priceListLineId: '502', goodName: 'Чай', price: 40, quantity: 1 }, 99, false)] };
  const foreignOrder = { ...head('foreign-15', '15.1', 'waiter', '15', 40, 0, 3), employeeId: 'other-waiter' };
  const terraceNumber = '18';
  const terraceCash = {
    ...head('cash-terrace', 'К-18', 'cashier', terraceNumber, 40, 0, 1),
    orderStatus: 'closed',
    waiterContext: { restaurantHallId: '18', tableId: terraceNumber, guestsCount: 1 },
  };
  const inactiveOrders = [
    { ...head('paid-14', '14.1', 'cashier', '14', 40, 0, 1), paymentStatus: 'paid' },
    { ...head('closed-14', '14.2', 'cashier', '14', 40, 0, 1), orderStatus: 'closed' },
    { ...head('cancelled-14', '14.3', 'cashier', '14', 40, 0, 1), orderStatus: 'cancelled' },
    { ...head('done-14', '14.4', 'cashier', '14', 40, 0, 1), fulfillmentStatus: 'done' },
  ];
  async function handle(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const json = (value: object, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    const ok = (data: object) => json({ ok: true, data });
    const failure = (errorCode: string, message: string, status?: number) => json({ ok: false, error: { code: errorCode, message } }, status);
    if (request.method === 'GET') {
      if (url.searchParams.get('token') !== token) return failure('UNAUTHORIZED', 'Доступ запрещён', 401);
      requests.push({ path });
      if (path.endsWith('/menus/today')) return ok({ meta: { logicDate: shiftDay }, units: [{ internalCode: '3000001', name: 'шт' }],
        goods: [{ internalCode: '10', name: 'Суп', unitInternalCode: '3000001', groupInternalCode: 'g1' }, { internalCode: '20', name: 'Чай', unitInternalCode: '3000001', groupInternalCode: 'g2' }],
        goodGroups: [{ internalCode: 'root', name: 'Все ТМЦ' }, { internalCode: 'g1', name: 'Первые блюда', parentInternalCode: 'root' }, { internalCode: 'g2', name: 'Напитки', parentInternalCode: 'root' }],
        goodGroupMemberships: [{ goodInternalCode: '10', groupInternalCode: 'g1', isPrimary: true }, { goodInternalCode: '20', groupInternalCode: 'g2', isPrimary: true }],
        priceLists: [{ internalCode: '5', name: 'Меню 5', priceListTypeName: 'menu', fromDate: shiftDay, toDate: shiftDay }],
        priceListLines: [{ internalCode: '501', priceListInternalCode: '5', goodInternalCode: '10', price: menuTotal, quantity: 0 }, { internalCode: 'duplicate', priceListInternalCode: '5', goodInternalCode: '10', price: 999, quantity: 30 }, { internalCode: '502', priceListInternalCode: '5', goodInternalCode: '20', price: 40 }],
        restaurantHalls: [
          { internalCode: '17', name: 'Основной зал', canvasWidth: 800, canvasHeight: 600 },
          ...(secondHall ? [{ internalCode: '18', name: 'Терраса', canvasWidth: 800, canvasHeight: 600 }] : []),
        ],
        restaurantTables: [
          ...['12','13','14','15','16','17'].map((number, index) => ({ internalCode: number, hallInternalCode: '17', number, shapeCode: 'rect', top: 0, left: index * 120, width: 110, height: 100, maxPersonCount: 4 })),
          ...(secondHall ? [{ internalCode: terraceNumber, hallInternalCode: '18', number: terraceNumber, shapeCode: 'rect', top: 0, left: 0, width: 110, height: 100, maxPersonCount: 4 }] : []),
        ],
      });
      if (path.endsWith('/orders/list')) {
        if (blockList) return failure('SYNC_FAILED', 'Список временно недоступен');
        const orders = shiftDay === day
          ? [cash.order, foreignOrder, ...inactiveOrders, ...(secondHall ? [terraceCash] : []), ...(current ? [current.order] : [])]
          : [];
        return ok({ meta: { logicDate: shiftDay }, orders });
      }
      if (path.endsWith('/orders/get')) {
        const id = url.searchParams.get('orderid');
        if (id === cash.order.orderid) return ok(cash);
        if (current && id === code) return ok(current);
        return failure('NOT_FOUND', 'Заказ не найден');
      }
    }
    if (request.method === 'POST' && /\/orders\/(create|update)$/.test(path)) {
      let raw = '';
      for await (const chunk of request) raw += String(chunk);
      const body = JSON.parse(raw) as { apiToken: string; cardToken: string; lines: IncomingLine[]; waiterContext: { guestsCount: number } };
      if (body.apiToken !== token) return failure('UNAUTHORIZED', 'Доступ запрещён', 401);
      requests.push({ path, items: body.lines.length, quantities: body.lines.map((line) => line.quantity), card: body.cardToken });
      if (path.endsWith('/update') && loseAddition) { loseAddition = false; request.socket.destroy(); return; }
      card = body.cardToken;
      const lines = [...(current?.lines ?? []), ...body.lines.map((row) => line(row, ++counter, !!card))].map((row) => line(row, Number(row.lineid.slice(5)), !!card));
      const gross = lines.reduce((sum, row) => sum + row.sumWithoutDiscount, 0);
      const discount = lines.reduce((sum, row) => sum + row.sumDiscount, 0);
      current = { order: head(code, '42', 'waiter', '12', gross, discount, body.waiterContext.guestsCount), lines };
      return ok(current);
    }
    return failure('NOT_FOUND', 'Неизвестный адрес', 404);
  }
  const server = createServer((request, response) => { void handle(request, response).catch(() => { response.writeHead(500); response.end(); }); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { token, requests, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    advanceShift(nextDay = '2026-12-18') { shiftDay = nextDay; }, partial(price: number) { blockList = true; menuTotal = price; }, loseAddition() { loseAddition = true; },
    async close() { server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve())); } };
}
