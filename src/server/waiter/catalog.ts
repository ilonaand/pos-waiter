import 'server-only';
import type { ClientSession, Model, QueryFilter } from 'mongoose';
import { byName, type Group, type Hall, type Menu, type Table } from '@/waiter/contracts';
import { activeMenu, audit, created, dateField, equals, WaiterError, type Row, type Store, type Actor } from './store';
import type { Catalog } from './external';

async function merge(model: Model<Row>, filter: QueryFilter<Row>, values: Record<string, unknown>, actor: Actor, session: ClientSession) {
  const current = await model.findOne(filter).session(session).lean();
  if (current) {
    const $set = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
    const $unset = Object.fromEntries(Object.entries(values).filter(([, value]) => value === undefined).map(([field]) => [field, 1]));
    await model.updateOne({ _id: current._id }, { $set: { ...$set, ...audit(actor.id) }, $unset }, { session, runValidators: true });
    return current._id;
  }
  const [result] = await model.create([{ ...filter, ...values, ...created(actor.id) }], { session });
  return result!._id;
}

export async function importCatalog(s: Store, actor: Actor, point: Row, packet: Catalog, day: string, session: ClientSession) {
  const units = new Map<string, Row['_id']>();
  for (const unit of packet.units) units.set(unit.internalCode, await merge(s.m('sys-ref:Unit'), { internalCode: unit.internalCode }, { name: unit.name }, actor, session));
  const hierarchyId = await merge(s.m('sys-ref:GroupHierarchy'), { code: 'waiter-menu' }, { name: 'Меню официанта' }, actor, session);
  const groups = new Map<string, { id: Row['_id']; ancestors: Row['_id'][] }>();
  for (const group of packet.goodGroups) {
    const parent = group.parentInternalCode ? groups.get(group.parentInternalCode) : undefined;
    if (group.parentInternalCode && !parent) throw new WaiterError('В справочнике групп не найден родитель категории.');
    const ancestors = parent ? [...parent.ancestors, parent.id] : [];
    const id = await merge(s.groups, { internalCode: group.internalCode }, {
      hierarchyId, name: (group.name || group.internalCode).slice(0, 120), parentId: parent?.id,
      ancestors, depth: ancestors.length, disabledInPos: !!group.disabled,
    }, actor, session);
    groups.set(group.internalCode, { id, ancestors });
  }
  const goods = new Map<string, Row['_id']>();
  const memberships = s.m('sys-ref:GoodGroupMembership');
  const assigned = new Set(packet.goodGroupMemberships.map((item) => item.goodInternalCode));
  const links = [...packet.goodGroupMemberships];
  for (const good of packet.goods) {
    const unitId = units.get(good.unitInternalCode ?? '3000001') ?? units.get('3000001');
    if (!unitId) throw new WaiterError(`У блюда «${good.name}» нет единицы измерения.`);
    const id = await merge(s.goods, { internalCode: good.internalCode }, {
      name: good.name.slice(0, 120), unitId, alias: good.alias?.slice(0, 16) || undefined,
      barcode: good.barcode || undefined, GTIN: good.GTIN && /^\d{8,14}$/.test(good.GTIN) ? good.GTIN : undefined,
      isFractional: !!good.isFractional, disabledInPos: !!good.disabled,
    }, actor, session);
    goods.set(good.internalCode, id);
    if (!assigned.has(good.internalCode) && good.groupInternalCode) links.push({ goodInternalCode: good.internalCode, groupInternalCode: good.groupInternalCode, isPrimary: true });
  }
  // Memberships in other hierarchies belong to other applications.
  await memberships.deleteMany({ hierarchyId, goodId: { $in: [...goods.values()] } }, { session });
  const seenMemberships = new Set<string>();
  for (const link of links) {
    const goodId = goods.get(link.goodInternalCode);
    const group = groups.get(link.groupInternalCode);
    const key = `${goodId}/${group?.id}`;
    if (!goodId || !group || seenMemberships.has(key)) continue;
    seenMemberships.add(key);
    await memberships.create([{ hierarchyId, goodId, groupId: group.id, isPrimary: link.isPrimary, ancestorGroupIds: group.ancestors, ...created(actor.id) }], { session });
  }
  const departmentId = await merge(s.m('sys-ref:Department'), { name: 'Служебное подразделение меню' }, { department: { kind: 'department', code: 'waiter-menu' } }, actor, session);
  const menus = new Map<string, Row['_id']>();
  for (const menu of packet.priceLists) {
    const priceListTypeId = await merge(s.m('pos:priceListType'), { name: menu.priceListTypeName }, {}, actor, session);
    const id = await merge(s.menus, { servicePointId: point._id, internalCode: menu.internalCode }, {
      name: menu.name, priceListTypeId, fromDate: dateField(menu.fromDate ?? day), toDate: menu.toDate ? dateField(menu.toDate) : undefined,
      navigationHierarchyId: hierarchyId, navigationMode: menu.noGroups ? 'flat' : 'tree', disabled: !!menu.disabled,
    }, actor, session);
    menus.set(menu.internalCode, id);
  }
  const seen = new Set<string>();
  const current = new Map<string, Row['_id'][]>();
  let duplicates = 0;
  for (const item of packet.priceListLines) {
    const priceListId = menus.get(item.priceListInternalCode);
    const goodId = goods.get(item.goodInternalCode);
    if (!priceListId || !goodId) throw new WaiterError('В меню есть позиция без связанного блюда или прайс-листа.');
    const key = `${priceListId}/${goodId}`;
    if (seen.has(key)) { duplicates++; continue; }
    seen.add(key);
    const id = await merge(s.items, { priceListId, goodId, departmentId }, {
      internalCode: item.internalCode, price: item.price, quantity: item.quantity ?? undefined, disabled: !!item.disabled,
    }, actor, session);
    const items = current.get(String(priceListId)) ?? [];
    items.push(id);
    current.set(String(priceListId), items);
  }
  for (const priceListId of menus.values()) {
    await s.items.updateMany({ priceListId, departmentId, _id: { $nin: current.get(String(priceListId)) ?? [] } }, { $set: { disabled: true, ...audit(actor.id) } }, { session });
  }
  const halls = new Map<string, Row['_id']>();
  for (const hall of packet.restaurantHalls) {
    const previous = await s.halls.findOne({ internalCode: hall.internalCode }).session(session).lean();
    if (previous?.servicePointId && !equals(previous.servicePointId, point._id)) throw new WaiterError('Код зала уже занят в другой точке. Проверьте справочники внешней системы.');
    const id = await merge(s.halls, { internalCode: hall.internalCode }, { name: hall.name, canvasWidth: hall.canvasWidth, canvasHeight: hall.canvasHeight, servicePointId: point._id }, actor, session);
    halls.set(hall.internalCode, id);
  }
  for (const { hallInternalCode, ...table } of packet.restaurantTables) {
    const restaurantHallId = halls.get(hallInternalCode);
    if (!restaurantHallId) throw new WaiterError('В каталоге есть стол без зала.');
    const previous = await s.tables.findOne({ internalCode: table.internalCode }).session(session).lean();
    if (previous && !equals(previous.restaurantHallId, restaurantHallId)) throw new WaiterError('Код стола уже занят в другом зале.');
    const existing = await s.tables.findOne({ restaurantHallId, number: table.number }).session(session).lean();
    await merge(s.tables, existing ? { _id: existing._id } : { internalCode: table.internalCode }, { ...table, restaurantHallId }, actor, session);
  }
  return duplicates;
}

export async function readRooms(s: Store, point: Row) {
  const rooms = await s.halls.find({ servicePointId: point._id }).lean();
  const surfaces = await s.tables.find({ restaurantHallId: { $in: rooms.map(({ _id }) => _id) } }).lean();
  const halls: Hall[] = rooms.map((row) => ({ id: String(row._id), name: row.name })).sort(byName);
  const tables: Table[] = surfaces.map((row) => ({ id: String(row._id), hall: String(row.restaurantHallId), number: row.number, seats: row.maxPersonCount }));
  tables.sort((a, b) => a.number.localeCompare(b.number, 'ru', { numeric: true }));
  return { halls, tables };
}
export async function readMenu(s: Store, point: Row, day: string, missing: boolean) {
  const lists = missing ? [] : await s.menus.find(activeMenu(point._id, day)).lean();
  const positions = await s.items.find({ priceListId: { $in: lists.map(({ _id }) => _id) } }).lean();
  const goodIds = positions.map(({ goodId }) => goodId);
  const hierarchyIds = lists.flatMap((menu) => menu.navigationHierarchyId ? [menu.navigationHierarchyId] : []);
  const [goods, memberships, categories] = await Promise.all([
    s.goods.find({ _id: { $in: goodIds } }).lean(),
    s.m('sys-ref:GoodGroupMembership').find({ goodId: { $in: goodIds }, hierarchyId: { $in: hierarchyIds } }).sort({ isPrimary: -1, _id: 1 }).lean(),
    s.groups.find({ hierarchyId: { $in: hierarchyIds } }).lean(),
  ]);
  const groups: Group[] = categories.map((group) => ({ id: String(group._id), name: group.name, parent: group.parentId ? String(group.parentId) : undefined,
    hidden: !!group.disabledInPos || /заготов|полуфабрикат|сырь[её]|ингредиент/i.test(group.name) }));
  const goodsById = new Map(goods.map((good) => [String(good._id), good]));
  const firstGroup = new Map<string, string>();
  for (const link of memberships) {
    const key = `${link.hierarchyId}/${link.goodId}`;
    if (!firstGroup.has(key)) firstGroup.set(key, String(link.groupId));
  }
  const menus: Menu[] = lists.map((list) => {
    const dishes = positions.filter((row) => equals(row.priceListId, list._id)).flatMap((row) => {
      const good = goodsById.get(String(row.goodId));
      return good ? [{ id: String(row._id), goodId: String(good._id), name: good.name, group: firstGroup.get(`${list.navigationHierarchyId}/${good._id}`), price: row.price, disabled: !!row.disabled }] : [];
    });
    return { id: String(list._id), name: list.name, flat: list.navigationMode === 'flat', dishes: dishes.sort(byName) };
  });
  return { menus: menus.sort(byName), groups };
}
