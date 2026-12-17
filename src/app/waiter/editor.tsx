'use client';

import { useState } from 'react';
import { byName, money, roundMoney, type Card, type Dish, type Group, type Line, type Order, type Table, type Workspace } from '@/waiter/contracts';
import { Empty, Icon, Modal, StatusTag } from './ui';

export type Draft = { base?: Order; table: Table; guests: number; number: string; menu?: string; card?: string; lines: Line[] };
export const fromOrder = (order: Order, table: Table, menu?: string): Draft => ({
  base: order, table, guests: order.guests, number: order.number, menu: order.menu ?? menu, card: order.card, lines: order.lines,
});

export function OrderEditor({ draft, data, update, changeCard, save, send, back, remove, recover }: {
  draft: Draft; data: Workspace; update: (draft: Draft) => void; changeCard: (card?: string) => void;
  save: () => void; send: () => void; back: () => void; remove: () => void; recover: () => void;
}) {
  const [tab, setTab] = useState<'menu' | 'order'>(draft.base?.readOnly ? 'order' : 'menu');
  const [group, setGroup] = useState<string>();
  const [search, setSearch] = useState('');
  const [cardPicker, setCardPicker] = useState(false);
  const [cardSearch, setCardSearch] = useState('');
  const [more, setMore] = useState(false);
  const base = draft.base;
  const editable = !base?.readOnly;
  const menu = data.menus.find((item) => item.id === draft.menu);
  const chosenCard = data.cards.find((card) => card.id === draft.card);
  const pending = draft.lines.filter((line) => !line.sent);
  const locked = draft.lines.filter((line) => line.sent);
  const activeCard = chosenCard?.token ?? '';
  const cardChanged = activeCard !== (base?.remoteCard ?? '');
  const extra = pending.reduce((sum, line) => sum + roundMoney(line.price * line.quantity), 0);
  const previousExtra = base?.lines.filter((line) => !line.sent).reduce((sum, line) => sum + line.gross, 0) ?? 0;
  const sentGross = base?.sent ? Math.max(0, base.gross - previousExtra) : 0;
  const sentTotal = base?.sent ? Math.max(0, base.total - previousExtra) : 0;
  const subtotal = sentGross + extra;
  const payable = sentTotal + extra;
  const discount = base?.sent ? base.discount : 0;
  const canSend = editable && !base?.firstUncertain && !base?.remoteEmpty && !pending.some((line) => line.uncertain) && (!!pending.length || (!!base?.sent && cardChanged));
  const cardDisabled = !editable || base?.remoteEmpty || base?.firstUncertain || base?.blockCard;
  const children = data.groups.filter((item) => !item.hidden);
  const groupsById = new Map(data.groups.map((item) => [item.id, item]));
  function groupVisible(id?: string) {
    const seen = new Set();
    while (id && !seen.has(id)) {
      const item = groupsById.get(id);
      if (item?.hidden) return false;
      seen.add(id);
      id = item?.parent;
    }
    return true;
  }
  const dishes = (menu?.dishes ?? []).filter((dish) => groupVisible(dish.group));
  function categories(parent?: string, seen = new Set<string>()): { group: Group; count: number }[] {
    return children.filter((item) => item.parent === parent && !seen.has(item.id)).flatMap((item) => {
      const own = dishes.filter((dish) => dish.group === item.id).length;
      const nested = categories(item.id, new Set([...seen, item.id]));
      return own ? [{ group: item, count: own + nested.reduce((sum, entry) => sum + entry.count, 0) }] : nested;
    }).sort((a, b) => byName(a.group, b.group));
  }
  const categoryList = menu?.flat ? [] : categories(group);
  const noCategory = categoryList.length === 0 && !group;
  const visible = dishes.filter((dish) => (menu?.flat || noCategory || dish.group === group) && dish.name.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru').trim()));
  function changeLine(line: Line, fields: Partial<Line>) {
    update({ ...draft, lines: draft.lines.map((item) => item === line ? { ...item, ...fields } : item) });
  }
  function removeLine(line: Line) { update({ ...draft, lines: draft.lines.filter((item) => item !== line) }); }
  function adjust(dish: Dish, difference: number) {
    const line = pending.find((item) => item.goodId === dish.goodId);
    if (line?.uncertain || dish.disabled || !editable) return;
    if (line) {
      const quantity = roundMoney(line.quantity + difference);
      if (quantity > 0) changeLine(line, { quantity }); else removeLine(line);
    } else if (difference > 0) {
      update({ ...draft, lines: [...draft.lines, { item: dish.id, goodId: dish.goodId, name: dish.name, price: dish.price,
        quantity: 1, comment: '', gross: dish.price, discount: 0, total: dish.price, sent: false, uncertain: false }] });
    }
  }
  const selectCard = (card?: Card) => { setCardPicker(false); if (card?.id !== draft.card) changeCard(card?.id); };
  const goGroup = (id?: string) => { setGroup(id); setSearch(''); };
  return <section className={`w-editor w-phone-${tab}`} aria-label="Экран заказа">
    <div className="w-editor-heading"><div className="w-row"><button className="w-icon" aria-label="Назад к списку" onClick={back}><Icon name="arrow" /></button>
      <div><p className="w-eyebrow">СТОЛ {draft.table.number || '0'} · {draft.guests} ГОСТ.</p><h1>Заказ № {draft.number}</h1></div></div>
      <div className="w-row">{base && <StatusTag order={base} />}
      {editable && data.menus.length > 1 && <select aria-label="Меню заказа" value={draft.menu ?? ''} disabled={!!base?.sent} onChange={(event) => {
        const menu = event.target.value;
        if (!draft.lines.length || window.confirm('Сменить меню и очистить непереданные позиции?')) { update({ ...draft, menu, lines: [] }); goGroup(); }
      }}>{draft.menu && !data.menus.some((item) => item.id === draft.menu) && <option value={draft.menu}>Предыдущее меню</option>}{data.menus.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      {base?.removable && <div className="w-relative"><button aria-expanded={more} onClick={() => setMore(!more)}>⋯ Ещё</button>{more && <div className="w-popup w-right"><button className="w-danger" onClick={() => { setMore(false); remove(); }}>Удалить черновик</button></div>}</div>}</div>
    </div>
    {editable && <div className="w-mobile-tabs w-switch"><button aria-pressed={tab === 'menu'} onClick={() => setTab('menu')}>Меню</button><button aria-pressed={tab === 'order'} onClick={() => setTab('order')}>Заказ · {draft.lines.length}</button></div>}
    <div className={`w-main-grid w-editor-grid ${editable ? '' : 'w-readonly'}`}>
      {editable && <div className="w-scroll w-menu-pane" aria-label="Меню">
        {menu ? <><div className="w-section-title"><p className="w-eyebrow">МЕНЮ · {menu.name}</p>
          {group && <button className="w-link" onClick={() => goGroup(groupsById.get(group)?.parent && categories().some((entry) => entry.group.id === groupsById.get(group)?.parent) ? groupsById.get(group)?.parent : undefined)}><Icon name="arrow" />Назад к категориям</button>}
          <h2>{group ? groupsById.get(group)?.name : noCategory || menu.flat ? 'Блюда' : 'Категории'}</h2></div>
          {!!categoryList.length && <div className="w-dishes">{categoryList.map(({ group: entry, count }) => <button className="w-category" key={entry.id} onClick={() => goGroup(entry.id)}><strong>{entry.name}</strong><span className="w-row w-between w-muted">{count} поз.<Icon name="right" /></span></button>)}</div>}
          {(noCategory || menu.flat || group) && <><label className="w-search"><Icon name="search" /><input type="search" placeholder="Найти блюдо" aria-label="Поиск блюда" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            {visible.length ? <div className="w-dishes">{visible.map((dish) => {
              const line = pending.find((item) => item.goodId === dish.goodId);
              const picked = line || locked.some((item) => item.goodId === dish.goodId);
              return <article key={dish.id} className={`w-dish ${picked ? 'w-picked' : ''}`}>
                <button className="w-dish-main" disabled={dish.disabled || !!line?.uncertain} onClick={() => adjust(dish, 1)}><strong>{dish.name}</strong><span>{money(dish.price)}</span>{dish.disabled && <span className="w-muted">Отключено</span>}</button>
                {line && !dish.disabled && !line.uncertain && <div className="w-stepper"><button aria-label={`Уменьшить: ${dish.name}`} onClick={() => adjust(dish, -1)}>−</button><strong>{line.quantity}</strong><button aria-label={`Добавить: ${dish.name}`} onClick={() => adjust(dish, 1)}>+</button></div>}
              </article>;
            })}</div> : !categoryList.length && <Empty title="Блюда не найдены">{search ? 'Попробуйте другое название.' : 'В меню пока нет позиций.'}</Empty>}</>}
          </> : <Empty title="Нет активного меню">Сохранённый состав виден справа. Обновите данные, чтобы проверить текущее меню.</Empty>}
      </div>}
      <aside className="w-basket" aria-label="Корзина">
        <div className="w-scroll w-basket-body"><div className="w-row w-between"><div><p className="w-eyebrow">СОСТАВ ЗАКАЗА</p><h2>{editable ? 'Корзина' : 'Просмотр заказа'}</h2></div><span className="w-count">{draft.lines.length}</span></div>
          {editable && <div className="w-row w-cardpick"><button disabled={!!cardDisabled} onClick={() => { setCardSearch(''); setCardPicker(true); }}><Icon name="card" />{chosenCard ? `Скидочная карта: ${chosenCard.token} · ${chosenCard.percent}%` : 'Добавить скидочную карту'}</button>
            {chosenCard && <button className="w-icon" aria-label="Снять скидочную карту" disabled={!!cardDisabled} onClick={() => changeCard(undefined)}><Icon name="close" /></button>}</div>}
          {!editable && base?.remoteCard && <p className="w-muted">Скидочная карта: {base.remoteCard}</p>}
          {base?.remoteEmpty && <p className="w-error">Состав во внешней системе пуст. Разберите заказ во внешней системе.</p>}
          {base?.firstUncertain && <div className="w-feedback"><p>Исход первой передачи неизвестен. Сначала убедитесь, что заказа нет во внешней системе.</p><button onClick={recover}>Проверил в системе — заказа нет, отправить заново</button></div>}
          {!draft.lines.length && <Empty title="В заказе пока нет блюд">{editable ? 'Добавьте блюда из меню или сохраните пустой черновик.' : 'В сохранённых данных нет позиций.'}</Empty>}
          <div className="w-stack">{draft.lines.map((line) => {
            const readOnly = !editable || line.sent || line.uncertain;
            return <article className="w-line" key={line.id ?? line.item}>
              <div className="w-row w-between"><strong>{line.name}</strong><strong>{money(line.sent ? line.total : roundMoney(line.price * line.quantity))}</strong></div>
              <div className="w-row w-between"><span className="w-muted">{line.quantity || 0} × {money(line.price)}</span>{line.sent && <span className="w-status w-sent"><i /> Передано</span>}{line.uncertain && <span className="w-status w-failed"><i /> Нужна сверка</span>}</div>
              {line.discount > 0 && <span className="w-muted">Скидка −{money(line.discount)}</span>}
              {!readOnly ? <><div className="w-row"><div className="w-stepper"><button aria-label={`Минус: ${line.name}`} onClick={() => line.quantity > 1 ? changeLine(line, { quantity: roundMoney(line.quantity - 1) }) : removeLine(line)}>−</button>
                <input aria-label={`Количество: ${line.name}`} type="number" inputMode="decimal" step="any" min="0" value={line.quantity || ''} onChange={(event) => changeLine(line, { quantity: Number(event.target.value) })} />
                <button aria-label={`Плюс: ${line.name}`} onClick={() => changeLine(line, { quantity: roundMoney(line.quantity + 1) })}>+</button></div><button className="w-icon w-danger" aria-label={`Удалить: ${line.name}`} onClick={() => removeLine(line)}><Icon name="close" /></button></div>
                <textarea rows={1} maxLength={500} aria-label={`Комментарий: ${line.name}`} placeholder="Комментарий к блюду" value={line.comment} onChange={(event) => changeLine(line, { comment: event.target.value })} /></> : line.comment && <p className="w-muted">{line.comment}</p>}
              {line.uncertain && editable && !base?.firstUncertain && <button className="w-danger" onClick={() => removeLine(line)}>Удалить спорную позицию</button>}
            </article>;
          })}</div>
        </div>
        <footer className="w-total"><div><span>Подытог</span><strong>{money(subtotal)}</strong></div>{base?.sent && <div><span>Скидка</span><strong>{discount ? '−' : ''}{money(discount)}</strong></div>}<div className="w-due"><span>К оплате</span><strong>{money(payable)}</strong></div>
          {editable && <><div className="w-total-actions"><button onClick={save}>Черновик</button><button className="w-primary" onClick={send} disabled={!canSend}><Icon name="send" />В работу</button></div>
          {chosenCard && (!base?.sent || cardChanged) && <p className="w-muted">Скидка будет применена после отправки в работу</p>}
          {!chosenCard && base?.remoteCard && <p className="w-muted">Скидка будет отменена после отправки в работу</p>}</>}</footer>
      </aside>
    </div>
    {cardPicker && <Modal title="Скидочная карта" onClose={() => setCardPicker(false)}><label>Номер карты<input type="search" value={cardSearch} onChange={(event) => setCardSearch(event.target.value)} placeholder="Поиск по номеру" /></label><div className="w-stack"><button onClick={() => selectCard()}>Без карты</button>{data.cards.filter((card) => card.token.includes(cardSearch.trim())).map((card) => <button key={card.id} onClick={() => selectCard(card)}>{card.token} · {card.name} · {card.percent}%</button>)}</div></Modal>}
  </section>;
}
