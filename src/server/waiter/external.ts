import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { applicationConfig } from '@/server/config';
import { WaiterError, type Row, type Store } from './store';

export type Connection = { baseUrl: string; token: string; timeout: number };
const key = () => createHash('sha256').update('waiter-connection\0' + applicationConfig().secret).digest();
export function seal(token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.');
}
function unseal(value: string) {
  const [iv, tag, body] = value.split('.').map((part) => Buffer.from(part, 'base64url'));
  const cipher = createDecipheriv('aes-256-gcm', key(), iv!);
  cipher.setAuthTag(tag!);
  return Buffer.concat([cipher.update(body!), cipher.final()]).toString('utf8');
}
export function endpoint(baseUrl: string) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new WaiterError('Укажите адрес HTTP(S) без логина, пароля и параметров.');
  return url.href.replace(/\/+$/, '');
}
export async function connection(s: Store, point: Row) {
  const saved = await s.connections.findOne({ pointId: point._id }).lean();
  const baseUrl = saved?.baseUrl ?? point.crmBaseUrl;
  if (!baseUrl) throw new WaiterError('Для этой точки не настроен обмен с внешней системой.');
  const token = saved ? unseal(saved.secret) : point.crmApiToken;
  return { saved, baseUrl: endpoint(baseUrl), token: token ?? '', timeout: Math.max(60, saved?.timeoutSeconds ?? Math.ceil((point.crmFetchMs ?? 0) / 1000)) };
}
export class ExternalError extends WaiterError {
  constructor(readonly code: string, message: string, readonly uncertain = false) { super(message, 502); }
}
const text = z.string();
const code = z.string().trim().min(1).max(50);
const pos = z.number().positive();
const amount = z.number().nonnegative();
const optionalCode = code.nullish();
const disabled = z.boolean().optional();
const day = z.iso.date().nullish();
const meta = z.object({ logicDate: day }).optional();
const common = { internalCode: code, name: text.trim().min(1).max(200) };
export const catalogSchema = z.object({
  meta, units: z.array(z.object(common)),
  goods: z.array(z.object({ ...common, unitInternalCode: optionalCode, groupInternalCode: optionalCode, disabled, alias: text.nullish(), barcode: text.nullish(), GTIN: text.nullish(), isFractional: z.boolean().optional() })),
  goodGroups: z.array(z.object({ ...common, name: text.trim().max(200), parentInternalCode: optionalCode, alias: text.nullish(), disabled })),
  goodGroupMemberships: z.array(z.object({ goodInternalCode: code, groupInternalCode: code, isPrimary: z.boolean() })).default([]),
  priceLists: z.array(z.object({ ...common, priceListTypeName: text.trim().min(1).max(200), fromDate: day, toDate: day, noGroups: z.boolean().optional(), disabled })),
  priceListLines: z.array(z.object({ internalCode: code, priceListInternalCode: code, goodInternalCode: code, price: amount, quantity: amount.nullish(), disabled })),
  restaurantHalls: z.array(z.object({ ...common, canvasWidth: pos, canvasHeight: pos })),
  restaurantTables: z.array(z.object({ internalCode: code, hallInternalCode: code, number: text.max(50), shapeCode: z.enum(['rect','ellipse','circle']).optional(), top: z.number(), left: z.number(), width: pos, height: pos, maxPersonCount: z.number().int().positive(), colorCode: text.optional() })),
});
const orderHead = z.object({
  orderid: code, number: text.max(50), orderMode: z.enum(['waiter','cashier','kiosk','preorder']),
  orderStatus: z.enum(['draft','active','closed','cancelled']), paymentStatus: z.enum(['unpaid','partial','paid','refunded','partially_refunded']),
  fulfillmentStatus: z.enum(['new','in_progress','ready','done']), priceListId: optionalCode, employeeId: optionalCode.or(z.literal('')),
  cardToken: text.default(''), openedAt: text.optional(), mongoOrderId: text.optional(),
  waiterContext: z.object({ restaurantHallId: optionalCode, tableId: code, guestsCount: z.number().int().optional() }).nullish(),
  sumWithoutDiscount: amount, sumDiscount: amount, sumWithDiscount: amount,
});
const remoteLine = z.object({
  lineid: code, mongoLineId: text.optional(), number: text.max(50), status: z.enum(['pending_approval','new','in_progress','ready','done','cancelled']),
  goodId: code, priceListLineId: optionalCode.or(z.literal('')), goodName: text.min(1).max(200), price: amount, priceSale: amount, quantity: pos,
  vatRate: z.number(), taxAmount: z.number(), sumWithoutDiscount: amount, sumDiscount: amount, sumWithDiscount: amount,
});
export const orderList = z.object({ meta, orders: z.array(orderHead) });
export const orderDetail = z.object({ order: orderHead, lines: z.array(remoteLine) });
export type Catalog = z.infer<typeof catalogSchema>;
export type RemoteOrder = z.infer<typeof orderHead>;
export type RemoteDetail = z.infer<typeof orderDetail>;
const envelope = z.object({ ok: z.boolean(), error: z.object({ code: text, message: text, details: z.object({ lines: z.array(z.object({ index: z.number(), message: text })) }).optional() }).optional(), data: z.unknown().optional() });
export async function requestPos<T>(config: Connection, path: string, schema: z.ZodType<T>, params?: Record<string, string>, body?: object): Promise<T> {
  const url = new URL(config.baseUrl + '/api/pos/' + path);
  if (!body) url.search = new URLSearchParams({ ...params, token: config.token }).toString();
  let response: Response;
  let raw: unknown;
  try {
    response = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(config.timeout * 1000),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, apiToken: config.token }) } : {}) });
    raw = await response.json();
  } catch {
    throw new ExternalError('CONNECTION', 'Внешняя система не ответила корректно. Проверьте связь и попробуйте ещё раз.', true);
  }
  const parsed = envelope.safeParse(raw);
  if ((!response.ok && response.status !== 401) || !parsed.success)
    throw new ExternalError('RESPONSE', 'Внешняя система вернула неожиданный ответ.', true);
  const redact = (message: string) => (config.token ? message.replaceAll(config.token, '•••') : message).slice(0, 350);
  if (!parsed.data.ok || response.status === 401) {
    const error = parsed.data.error;
    const details = error?.details?.lines?.slice(0, 4).map((line) => `Позиция ${line.index + 1}: ${redact(line.message)}`).join(' ');
    const reason = response.status === 401 ? 'Доступ запрещён: проверьте ключ точки.' : redact(error?.message ?? 'Ошибка во внешней системе.');
    throw new ExternalError(error?.code ?? 'RESPONSE', [reason, details].filter(Boolean).join(' '), error?.code === 'SYNC_FAILED');
  }
  const contents = schema.safeParse(parsed.data.data);
  if (!contents.success) throw new ExternalError('RESPONSE', 'Структура ответа внешней системы не соответствует договорённому формату.', true);
  return contents.data;
}
