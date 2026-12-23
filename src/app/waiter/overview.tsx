'use client';

import { useEffect, useState } from 'react';
import { isOpenOnMap, money, shiftBusinessDay, statuses, type OrderTime, type Status, type Summary, type Table, type Workspace } from '@/waiter/contracts';
import { clock, Empty, Icon, shortDate, StatusTag } from './ui';
import { query } from './client';

type TableLine = { order: string; name: string; quantity: number };

function TableOrderTime({ order, day }: { order: OrderTime; day: string }) {
  if (order.day === day) {
    return <time className="w-muted w-table-time" dateTime={order.openedAt || undefined}>{clock(order.openedAt)}</time>;
  }
  const date = order.openedAt
    ? new Date(order.openedAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })
    : shortDate(order.day);
  return <time className="w-old" dateTime={order.openedAt || order.day}>Прошлая смена · {date}</time>;
}
export function HallMap({ data, point, hall, table, selectHall, selectTable, create, showOrder }: {
  data: Workspace; point: string; hall?: string; table?: string; selectHall: (id: string) => void; selectTable: (id?: string) => void;
  create: (table: Table) => void; showOrder: (order: Summary) => void;
}) {
  const [composition, setComposition] = useState<{ table: string; lines: TableLine[] }>();
  useEffect(() => {
    if (!table) return;
    let active = true;
    void query<TableLine[]>({ point, table, view: 'table' }).then((lines) => {
      if (active) setComposition({ table, lines });
    }).catch(() => { if (active) setComposition(undefined); });
    return () => { active = false; };
  }, [point, table, data.orders]);
  const tables = data.tables.filter((item) => item.hall === hall);
  const selected = tables.find((item) => item.id === table);
  const yesterday = shiftBusinessDay(data.day, -1);
  const activeOrders = data.orders.filter((row) => isOpenOnMap(row, data.day, yesterday));
  const tableOrders = selected ? activeOrders.filter((row) => row.table === selected.id) : [];
  return <section className="w-main-grid w-map-grid" aria-label="Карта залов">
    <div className="w-scroll w-map" onClick={(event) => {
      if ((event.target === event.currentTarget || (event.target as HTMLElement).classList.contains('w-tables')) && selected && !tableOrders.some((row) => row.source === 'mine')) selectTable(undefined);
    }}>
      <div className="w-section-title"><p className="w-eyebrow">РАБОЧАЯ ЗОНА</p><h1>Карта залов</h1><p className="w-muted">Выберите стол, чтобы принять заказ или посмотреть, что уже в работе.</p></div>
      <div className="w-halls" aria-label="Залы">
        {data.halls.map((room) => <button key={room.id} aria-pressed={hall === room.id} onClick={() => selectHall(room.id)}>{room.name}<span>{activeOrders.filter((row) => row.source === 'mine' && row.hall === room.id).length}</span></button>)}
      </div>
      {tables.length ? <div className="w-tables">
        {tables.map((item) => {
          const orders = activeOrders.filter((row) => row.table === item.id);
          const own = orders.find((row) => row.source === 'mine');
          const first = own ?? orders[0];
          const orderTime = first ?? data.tableOrderTimes[item.id];
          const busy = data.busy.includes(item.id) && !own && !orders.length;
          const count = data.openOrderCounts[item.id] ?? 0;
          const free = !first && !busy && count === 0;
          return <button key={item.id} className={`w-table ${first ? `w-${first.status}` : free ? 'w-table-free' : ''}`} aria-pressed={table === item.id} disabled={busy} onClick={() => { selectTable(item.id); if (!orders.length && !data.busy.includes(item.id)) create(item); }}>
            <span className="w-row w-between"><strong>Стол {item.number || '0'}</strong><span className="w-muted w-row w-table-count" title={`Открытых заказов: ${count}`}><Icon name="guests" size={15} />{count > 0 ? count : null}</span></span>
            <span className="w-table-info">{first ? <StatusTag order={first} showIndicator={false} /> : <span className="w-status w-free">{free ? 'Свободен' : 'Занят'}</span>}
            {first && <span className="w-table-total">{money(orders.reduce((sum, row) => sum + row.total, 0))}</span>}</span>
            {orderTime && <TableOrderTime order={orderTime} day={data.day} />}
          </button>;
        })}
      </div> : <Empty title={data.halls.length ? 'В этом зале пока нет столов' : 'Залы ещё не загружены'}>Карта заполняется из внешней системы при обновлении данных.</Empty>}
      {tables.length > 0 && <div className="w-legend"><span className="w-status w-free"><i />Свободен</span><span className="w-status w-draft"><i />Черновик</span><span className="w-status w-sent"><i />Передан</span><span className="w-status w-addition"><i />Дозаказ</span></div>}
    </div>
    <aside className={`w-scroll w-aside ${selected ? 'w-has-table' : ''}`} aria-label="Заказы выбранного стола">
      {selected ? <><div className="w-row w-between"><div><p className="w-eyebrow">ВЫБРАННЫЙ СТОЛ</p><h2>Стол {selected.number || '0'}</h2></div><span className="w-row w-muted"><Icon name="guests" />{selected.seats} мест</span></div>
        {tableOrders.length ? <div className="w-stack">{tableOrders.map((order) => <button key={order.id} className="w-order-tile" onClick={() => showOrder(order)}><span className="w-row w-between"><strong>Заказ № {order.number}</strong><Icon name="right" /></span><span className="w-row w-between"><StatusTag order={order} /><strong>{money(order.total)}</strong></span><span className="w-muted">{order.source === 'cash' ? 'Заказ с кассы · ' : ''}{order.guests} гост. · {clock(order.openedAt)}</span>{composition?.table === selected.id && composition.lines.filter((line) => line.order === order.id).map((line, index) => <span key={index} className="w-muted">{line.name} · {line.quantity} поз.</span>)}</button>)}</div> : <p className="w-muted">Открытых заказов за столом нет.</p>}
        {!data.busy.includes(selected.id) && <button className="w-primary w-full" onClick={() => create(selected)}>＋ Новый заказ</button>}
      </> : <Empty title="Стол не выбран">Здесь появятся заказы выбранного стола.</Empty>}
    </aside>
  </section>;
}

export type OrderSourceFilter = 'all' | 'mine' | 'cash';

export function OrdersList({ data, showOrder, deleteOrder, source, setSource, hall, setHall, filter, setFilter }: {
  data: Workspace; showOrder: (order: Summary) => void; deleteOrder: (order: Summary) => void; source: OrderSourceFilter; setSource: (value: OrderSourceFilter) => void;
  hall: string; setHall: (value: string) => void; filter: Status[]; setFilter: (value: Status[]) => void;
}) {
  const [menu, setMenu] = useState<string>();
  const orders = data.shiftOrders.filter((row) =>
    (source === 'all' || row.source === source) && (!hall || row.hall === hall) && (!filter.length || filter.includes(row.status)),
  );
  const hallNames = new Map(data.halls.map((item) => [item.id, item.name]));
  const tableNumbers = new Map(data.tables.map((item) => [item.id, item.number]));
  return <section className="w-scroll w-list" aria-label="Все заказы">
    <div className="w-section-title"><p className="w-eyebrow">ЗАКАЗЫ СМЕНЫ</p><h1>Все заказы</h1><p className="w-muted">Откройте заказ, чтобы посмотреть состав и состояние.</p></div>
    <div className="w-filters"><div className="w-switch"><button aria-pressed={source === 'mine'} onClick={() => setSource('mine')}>Мои заказы</button><button aria-pressed={source === 'cash'} onClick={() => setSource('cash')}>С кассы</button></div>
      <select aria-label="Фильтр по залу" value={hall} onChange={(event) => setHall(event.target.value)}><option value="">Все залы</option>{data.halls.map((room) => <option key={room.id} value={room.id}>{room.name}</option>)}</select>
      <details className="w-filter-status"><summary>{filter.length ? `Статусы: ${filter.length}` : 'Все статусы'}</summary><div className="w-popup">{(Object.keys(statuses) as Status[]).map((status) => <label key={status}><input type="checkbox" checked={filter.includes(status)} onChange={() => setFilter(filter.includes(status) ? filter.filter((value) => value !== status) : [...filter, status])} />{statuses[status]}</label>)}</div></details>
      <button className="w-link" onClick={() => { setSource('all'); setHall(''); setFilter([]); }}>Сбросить</button></div>
    {orders.length ? <div className="w-order-grid"><div className="w-order-grid-header"><span>Номер и время</span><span>Зал / стол</span><span>Гости</span><span>Статус</span><span>Сумма</span><span>Действия</span></div>
      {orders.map((order) => <div className="w-order-grid-row" key={order.id}>
        {order.source === 'other'
          ? <span className="w-row w-order-number"><strong>№ {order.number}</strong><span className="w-muted">{clock(order.openedAt)}</span></span>
          : <button className="w-link w-order-number" onClick={() => showOrder(order)}><strong>№ {order.number}</strong><span className="w-muted">{clock(order.openedAt)}</span></button>}
        <span>{hallNames.get(order.hall)} · Стол {tableNumbers.get(order.table) || '0'}</span><span className="w-row"><Icon name="guests" size={15} />{order.guests}</span>
        <StatusTag order={order} /><strong>{money(order.total)}</strong>
        <div className="w-relative w-row">{order.source !== 'other' && <>
          {order.removable ? <button onClick={() => setMenu(menu === order.id ? undefined : order.id)} aria-expanded={menu === order.id}>Ещё</button> : <button className="w-icon" aria-label={`Открыть заказ ${order.number}`} onClick={() => showOrder(order)}><Icon name="right" /></button>}
          {menu === order.id && <div className="w-popup w-right"><button className="w-danger" onClick={() => { setMenu(undefined); deleteOrder(order); }}>Удалить черновик</button></div>}
        </>}</div>
      </div>)}
    </div> : <Empty title="Заказов пока нет">{filter.length || hall ? 'Измените фильтры, чтобы увидеть другие заказы.' : 'Заказы появятся здесь, когда будут сохранены или получены с кассы.'}</Empty>}
  </section>;
}
