'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { signOut } from 'next-auth/react';
import { signOutOnCurrentHost } from '@gdmn/user-profile';
import { useUserProfile, userProfileAdapter } from '../_components/UserProfileProvider';
import { isOpenOnMap, shiftBusinessDay, type EditOrder, type Order, type Point, type Status, type Summary, type Table, type Workspace } from '@/waiter/contracts';
import { Administration } from './administration';
import { command, query } from './client';
import { fromOrder, OrderEditor, type Draft } from './editor';
import { HallMap, OrdersList, type OrderSourceFilter } from './overview';
import { Empty, Icon, Modal, shortDate } from './ui';

type Page = 'map' | 'list';
type Feedback = { text: string; error?: boolean };
type Confirm = { title: string; message?: string; action: string; danger?: boolean; run: () => void };
const blank: Workspace = { day: '', halls: [], tables: [], busy: [], menus: [], groups: [], cards: [], orders: [], shiftOrders: [], openOrderCounts: {}, tableOrderTimes: {} };
export function Waiter({ points: initialPoints, user }: { points: Point[]; user: { name: string; isAdmin: boolean } }) {
  const { snapshot, setSnapshot } = useUserProfile();
  const [theme, setTheme] = useState<'light' | 'dark'>('dark');
  const [points, setPoints] = useState(initialPoints);
  const [pointId, setPoint] = useState<string>();
  const [data, setData] = useState(blank);
  const [page, setPage] = useState<Page>('map');
  const [hall, setHall] = useState<string>();
  const [table, setTable] = useState<string>();
  const [source, setSource] = useState<OrderSourceFilter>('all');
  const [listHall, setListHall] = useState('');
  const [status, setStatus] = useState<Status[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [admin, setAdmin] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const [guests, setGuests] = useState<{ table: Table; count: number }>();
  const [confirm, setConfirm] = useState<Confirm>();
  const [accountOpen, setAccountOpen] = useState(false);
  const point = points.find((item) => item.id === pointId);
  useEffect(() => {
    const preference = snapshot?.preferences.theme;
    if (preference === 'light' || preference === 'dark') setTheme(preference);
  }, [snapshot?.preferences.theme]);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const run = useCallback(async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setFeedback(undefined);
    try { await work(); }
    catch (error) { setFeedback({ text: error instanceof Error ? error.message : 'Не удалось выполнить действие.', error: true }); }
    finally { pending.current = false; setBusy(false); }
  }, []);
  async function load(id: string, reset = false) {
    const result = await query<Workspace>({ point: id });
    setData(result);
    setHall((previous) => !reset && result.halls.some((room) => room.id === previous) ? previous : result.lastHall ?? result.halls[0]?.id);
    if (reset) { setTable(undefined); setListHall(''); setStatus([]); setSource('all'); }
    return result;
  }
  async function refresh(id: string, reset = false) {
    let report: { ok: boolean; message: string };
    try { report = await command('refresh', { point: id }); }
    catch (error) { report = { ok: false, message: error instanceof Error ? error.message : 'Не удалось обновить данные.' }; }
    await load(id, reset);
    setFeedback({ text: report.message, error: !report.ok });
  }
  function choose(id: string) {
    setPoint(id); setData(blank); setPage('map');
    void run(() => refresh(id, true));
  }
  function startOrder(selected: Table) {
    if (!data.menus.length) { setFeedback({ text: 'На сегодня нет активного меню. Обновите данные или обратитесь к администратору.', error: true }); return; }
    if (data.busy.includes(selected.id)) { setFeedback({ text: 'Стол занят другим официантом.', error: true }); return; }
    setGuests({ table: selected, count: 1 });
  }
  function createOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!guests || !data.menus[0]) return;
    const number = guests.table.number || '0';
    const used = new Set(data.orders.filter((order) => order.table === guests.table.id && !['done','cancelled'].includes(order.status)).map((order) => order.number));
    let suffix = 1;
    while (used.has(`${number}.${suffix}`)) suffix++;
    setDraft({ table: guests.table, guests: guests.count, number: `${number}.${suffix}`, menu: data.menus[0].id, lines: [] });
    setGuests(undefined); setDirty(true); setFeedback(undefined);
  }
  function showOrder(summary: Summary) {
    if (!pointId) return;
    void run(async () => {
      const result = await command<{ order: Order; message?: string }>('open', { point: pointId, order: summary.id });
      const selected = data.tables.find((item) => item.id === result.order.table);
      if (!selected) throw new Error('Стол заказа не найден в выбранной точке.');
      setDraft(fromOrder(result.order, selected, data.menus[0]?.id));
      setDirty(false);
      await load(pointId);
      if (result.message) setFeedback({ text: result.message, error: true });
    });
  }
  function hasOwnOrderAtSelectedTable() {
    const yesterday = shiftBusinessDay(data.day, -1);
    return data.orders.some((order) => order.table === table && order.source === 'mine' && isOpenOnMap(order, data.day, yesterday));
  }
  function closeOrder(next = page) {
    const close = () => {
      if (!hasOwnOrderAtSelectedTable()) setTable(undefined);
      setDraft(undefined); setDirty(false); setPage(next);
    };
    if (dirty) setConfirm({ title: 'Отменить несохранённые правки?', action: 'Отменить правки', danger: true, run: close }); else close();
  }
  function changePage(next: Page) { closeOrder(next); setAdmin(false); }
  function payload(value: Draft): EditOrder {
    const lines = value.lines.filter((line) => !line.sent);
    if (!value.menu || !pointId) throw new Error('Для заказа нужно активное меню.');
    if (lines.some((line) => !line.item || !Number.isFinite(line.quantity) || line.quantity <= 0)) throw new Error('Укажите количество больше нуля для каждой позиции.');
    return { point: pointId, order: value.base?.id, revision: value.base?.revision, table: value.table.id, guests: value.guests, menu: value.menu, card: value.card,
      lines: lines.map((line) => ({ item: line.item!, id: line.id, quantity: line.quantity, comment: line.comment })) };
  }
  function save(value: Draft, stay = false) {
    if (!pointId) return;
    void run(async () => {
      const result = await command<Order>('save', payload(value));
      if (stay) setDraft(fromOrder(result, value.table, value.menu)); else setDraft(undefined);
      setDirty(false); setTable(value.table.id);
      await load(pointId);
      setFeedback({ text: stay ? 'Скидочная карта в заказе обновлена.' : result.sent ? 'Изменения заказа сохранены.' : 'Черновик сохранён.' });
    });
  }
  function send(value: Draft) {
    if (!pointId) return;
    const submit = () => { void run(async () => {
      const result = await command<{ order: Order; ok: boolean; message: string }>('send', { ...payload(value), confirmed: true });
      setDraft(result.ok ? undefined : fromOrder(result.order, value.table, value.menu)); setDirty(false); setTable(value.table.id);
      await load(pointId);
      setFeedback({ text: result.message, error: !result.ok });
    }); };
    if (!value.base?.confirmedBefore) setConfirm({ title: 'Передать заказ в работу?', message: 'Новые позиции будут переданы на производство.', action: 'Передать', run: submit });
    else submit();
  }
  function remove(order: Summary) {
    if (!pointId) return;
    setConfirm({ title: 'Удалить черновик заказа?', action: 'Удалить', danger: true, run: () => { void run(async () => {
      await command('delete', { point: pointId, order: order.id });
      setDraft(undefined); setDirty(false); await load(pointId); setFeedback({ text: 'Черновик удалён.' });
    }); } });
  }
  function recover(value: Draft) {
    if (!pointId || !value.base) return;
    const order = value.base.id;
    setConfirm({ title: 'Повторить первую передачу?', message: 'Подтвердите, что вы проверили заказ во внешней системе и его там нет.', action: 'Снять отметку и передать', run: () => {
      void run(async () => {
        const initialized = await command<Order>('recover', { point: pointId, order });
        const result = await command<{ order: Order; ok: boolean; message: string }>('send', { ...payload(fromOrder(initialized, value.table, value.menu)), confirmed: true });
        setDraft(result.ok ? undefined : fromOrder(result.order, value.table, value.menu)); setDirty(false);
        await load(pointId); setFeedback({ text: result.message, error: !result.ok });
      });
    } });
  }
  function selectHall(id: string) {
    if (!pointId) return;
    setHall(id);
    if (!hasOwnOrderAtSelectedTable()) setTable(undefined);
    void command('hall', { point: pointId, hall: id }).catch(() => setFeedback({ text: 'Не удалось запомнить выбранный зал.', error: true }));
  }
  function switchTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next); setAccountOpen(false);
    void userProfileAdapter.savePreferences({ theme: next, uiLocale: 'ru' }).then((preferences) => { if (snapshot) setSnapshot({ ...snapshot, preferences }); })
      .catch(() => setFeedback({ text: 'Не удалось сохранить тему в учётной записи.', error: true }));
  }
  function leave() {
    const action = () => { void signOutOnCurrentHost(signOut, '/waiter/sign-in'); };
    if (dirty) setConfirm({ title: 'Выйти без сохранения правок?', action: 'Выйти', danger: true, run: action }); else action();
  }
  return <main className="waiter-app" data-mode={theme} lang="ru" aria-busy={busy}>
    <header className="w-header"><div className="w-brand"><span className="w-mark"><Icon name="map" size={19} /></span><div><strong>{point?.name ?? 'Рабочее место официанта'}</strong><span>ОФИЦИАНТ · 2.0</span></div></div>
      <div className="w-header-actions">
        <button className="w-icon w-refresh" disabled={!pointId || busy} title="Обновить данные" aria-label="Обновить данные" onClick={() => { if (pointId) void run(() => refresh(pointId)); }}><Icon name="refresh" /></button>
        {pointId && <span className="w-shift"><i />Смена · {shortDate(data.day)}</span>}
        <div className="w-relative"><button className="w-icon" aria-label="Меню учётной записи" aria-expanded={accountOpen} disabled={busy} onClick={() => setAccountOpen(!accountOpen)}><Icon name="account" /></button>
          {accountOpen && <div className="w-popup w-right"><strong>{user.name}</strong><button onClick={switchTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} />{theme === 'dark' ? 'Светлая тема' : 'Тёмная тема'}</button>
            {pointId && <button disabled={dirty} onClick={() => { setPoint(undefined); setDraft(undefined); setData(blank); setAccountOpen(false); setFeedback(undefined); }}>Сменить точку</button>}
            <button onClick={leave}>Выйти</button></div>}</div>
        {user.isAdmin && <button className="w-admin-button" aria-label="Администрирование" title={dirty ? 'Сначала сохраните или отмените правки' : 'Администрирование'} disabled={dirty || busy} onClick={() => { setAdmin(true); setAccountOpen(false); setFeedback(undefined); }}><Icon name="gear" /><span>Администрирование</span></button>}
      </div>
      {busy && <div className="w-progress" role="progressbar" aria-label="Обмен данными" />}
    </header>
    <nav className="w-nav" aria-label="Рабочие экраны"><div className="w-switch"><button aria-pressed={page === 'map' && !draft && !admin} onClick={() => changePage('map')} disabled={busy}><Icon name="map" />Карта залов</button><button aria-pressed={page === 'list' && !draft && !admin} onClick={() => changePage('list')} disabled={busy}><Icon name="list" />Все заказы</button></div>
      <span className="w-nav-note">{pointId ? `${data.halls.length} зал. · ${data.tables.length} стол.` : 'Ресторанный сервис'}</span></nav>
    {feedback && <div className={`w-feedback w-banner ${feedback.error ? 'w-error' : ''}`}><p role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p><button className="w-icon" aria-label="Закрыть сообщение" onClick={() => setFeedback(undefined)}><Icon name="close" /></button></div>}
    <div className={`w-content ${busy ? 'w-blocked' : ''}`} inert={busy}>
      {admin ? <Administration points={points} current={pointId} onBack={() => setAdmin(false)} run={run} onSave={async (id) => {
        setPoints(await query<Point[]>({ view: 'points' })); setPoint(id); setAdmin(false); setPage('map'); await refresh(id, true);
      }} /> : !pointId ? <section className="w-scroll w-point-view"><div className="w-section-title"><p className="w-eyebrow">НАЧАЛО СМЕНЫ</p><h1>Выберите точку обслуживания</h1><p className="w-muted">Здесь откроются залы и заказы вашей смены.</p></div>
        {points.length ? <div className="w-admin-menu">{points.map((item) => <button key={item.id} className="w-order-tile" onClick={() => choose(item.id)}><span className="w-row w-between"><strong>{item.name}</strong><Icon name="right" /></span><span className="w-muted">Открыть рабочее место</span></button>)}</div> : <Empty title="Нет подключённых точек">{user.isAdmin ? 'Точка не настроена — нажмите «Администрирование» справа вверху.' : 'Для начала работы администратор должен подключить точку.'}</Empty>}
      </section> : busy && data === blank ? <div className="w-skeleton" aria-hidden="true">{[1,2,3,4,5,6,7,8].map((key) => <span key={key} />)}</div> : draft ?
        <OrderEditor key={draft.base?.id ?? draft.table.id} draft={draft} data={data} update={(value) => { setDraft(value); setDirty(true); }} changeCard={(card) => save({ ...draft, card }, true)} save={() => save(draft)} send={() => send(draft)} back={() => closeOrder()} remove={() => draft.base && remove(draft.base)} recover={() => recover(draft)} /> :
        page === 'map' ? <HallMap data={data} point={pointId} hall={hall} table={table} selectHall={selectHall} selectTable={setTable} create={startOrder} showOrder={showOrder} /> :
        <OrdersList data={data} showOrder={showOrder} deleteOrder={remove} source={source} setSource={setSource} hall={listHall} setHall={setListHall} filter={status} setFilter={setStatus} />}
    </div>
    {guests && <Modal title={`Стол ${guests.table.number || '0'} · количество гостей`} onClose={() => setGuests(undefined)}><form className="w-form" onSubmit={createOrder}><label>Количество гостей<input type="number" required min="1" step="1" inputMode="numeric" value={guests.count || ''} onChange={(event) => setGuests({ table: guests.table, count: Number(event.target.value) })} /></label><button className="w-primary" type="submit">Создать заказ</button></form></Modal>}
    {confirm && <Modal title={confirm.title} onClose={() => setConfirm(undefined)}>{confirm.message && <p>{confirm.message}</p>}<div className="w-row w-wrap"><button onClick={() => setConfirm(undefined)}>Отмена</button><button className={confirm.danger ? 'w-danger' : 'w-primary'} onClick={() => { const action = confirm.run; setConfirm(undefined); action(); }}>{confirm.action}</button></div></Modal>}
  </main>;
}
