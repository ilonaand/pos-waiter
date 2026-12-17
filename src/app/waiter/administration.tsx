'use client';

import { useEffect, useState, type FormEvent } from 'react';
import type { Card, Point, PointSettings } from '@/waiter/contracts';
import { command, query } from './client';
import { Empty, Icon } from './ui';

type Section = 'home' | 'point' | 'staff' | 'discount';
type Staff = { id: string; name: string; code: string; email: string; hasPin: boolean };
type Program = { id: string; name: string; percent: number };
const types = { restaurant: 'Ресторан', cafe: 'Кафе', canteen: 'Столовая', store: 'Магазин', pickupPoint: 'Пункт выдачи', other: 'Другая точка' };
const initial = { name: '', type: 'restaurant', baseUrl: '', timeout: 60, token: '' } as const;
type Fields = { name: string; type: PointSettings['type']; baseUrl: string; timeout: number; token: string };
const values = (event: FormEvent<HTMLFormElement>) => Object.fromEntries(new FormData(event.currentTarget));
export function Administration({ points, current, onBack, onSave, run }: {
  points: Point[]; current?: string; onBack: () => void; onSave: (point: string) => Promise<void>;
  run: (work: () => Promise<void>) => Promise<void>;
}) {
  const [section, setSection] = useState<Section>(points.length ? 'home' : 'point');
  const [point, setPoint] = useState(current ?? points[0]?.id ?? '');
  const [fields, setFields] = useState<Fields>(initial);
  const [note, setNote] = useState('');
  const [staff, setStaff] = useState<Staff[]>([]);
  const [person, setPerson] = useState<Staff>();
  const [programs, setPrograms] = useState<Program[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [program, setProgram] = useState<Program>();
  const [formKey, setFormKey] = useState(0);
  async function loadCards(id: string) {
    const [programList, workspace] = await Promise.all([query<Program[]>({ point: id, view: 'programs' }), query<{ cards: Card[] }>({ point: id })]);
    setPrograms(programList); setCards(workspace.cards);
  }
  useEffect(() => {
    if (section === 'home') return;
    void run(async () => {
      if (section === 'point') setFields(point ? { ...await query<Omit<Fields,'token'>>({ point, view: 'settings' }), token: '' } : initial);
      if (section === 'staff') setStaff(await query<Staff[]>({ view: 'staff' }));
      if (section === 'discount' && point) await loadCards(point);
    });
    // Each section loads only its own records or the selected point's settings.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, point]);
  function sectionTo(next: Section) { setSection(next); setNote(''); }
  function submitPoint(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const payload = { ...fields, ...(point ? { point } : {}) };
      const saved = await command<{ id: string }>('point.save', payload);
      setPoint(saved.id); setFields((value) => ({ ...value, token: '' }));
      await onSave(saved.id);
    });
  }
  const title = { home: 'Администрирование', point: 'Настройки точки', staff: 'Сотрудники', discount: 'Карты скидок' }[section];
  return <section className="w-scroll w-admin"><div className="w-section-title">
    <button className="w-link" onClick={section === 'home' || !points.length ? onBack : () => sectionTo('home')}><Icon name="arrow" />Назад</button>
    <p className="w-eyebrow">УПРАВЛЕНИЕ ТОЧКОЙ</p><h1>{title}</h1></div>
    {section === 'home' && <div className="w-admin-menu">{([['point','Настройки точки','Адрес, ключ доступа и проверка связи'],['staff','Сотрудники','Имена, коды и ПИН для входа'],['discount','Карты скидок','Программы и действующие номера карт']] as const).map(([id,label,description]) =>
      <button className="w-order-tile" key={id} onClick={() => sectionTo(id)}><span className="w-row w-between"><strong>{label}</strong><Icon name="right" /></span><span className="w-muted">{description}</span></button>)}</div>}
    {section === 'point' && <form className="w-panel w-form" onSubmit={submitPoint} autoComplete="off">
      {!!points.length && <label>Точка<select value={point} onChange={(event) => { setPoint(event.target.value); setNote(''); }}><option value="">Новая точка</option>{points.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <label>Название точки<input required value={fields.name} maxLength={200} onChange={(event) => setFields({ ...fields, name: event.target.value })} /></label>
      <label>Тип точки<select value={fields.type} onChange={(event) => setFields({ ...fields, type: event.target.value as Fields['type'] })}>{Object.entries(types).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
      <label>Адрес внешней системы<input type="url" name="pos-endpoint" autoComplete="off" required value={fields.baseUrl} placeholder="https://pos.example.org" onChange={(event) => setFields({ ...fields, baseUrl: event.target.value })} /></label>
      <label>Ключ доступа<input type="password" name="pos-integration-token" autoComplete="new-password" required={!point} value={fields.token} placeholder={point ? 'Оставьте пустым, чтобы сохранить прежний ключ' : 'Статический ключ внешней системы'} onChange={(event) => setFields({ ...fields, token: event.target.value })} /></label>
      <label>Ожидание ответа, секунд<input type="number" min="60" step="1" required value={fields.timeout || ''} onChange={(event) => setFields({ ...fields, timeout: Number(event.target.value) })} /></label>
      <div className="w-row w-wrap"><button type="button" onClick={(event) => { if (!event.currentTarget.form?.reportValidity()) return; void run(async () => {
        const value = await command<{ message: string }>('point.test', { ...fields, ...(point ? { point } : {}) }); setNote(value.message);
      }); }}>Проверить связь</button><button className="w-primary" type="submit">Сохранить настройки</button></div>
      {note && <p role="status">{note}</p>}
    </form>}
    {section === 'staff' && <div className="w-admin-columns"><div className="w-panel"><div className="w-row w-between"><h2>Сотрудники точки</h2><button onClick={() => { setPerson(undefined); setFormKey(formKey + 1); }}>＋ Добавить</button></div>
      {staff.length ? <div className="w-stack">{staff.map((item) => <button key={item.id} className="w-order-tile" onClick={() => { setPerson(item); setFormKey(formKey + 1); }}><strong>{item.name}</strong><span className="w-muted">Код {item.code}{item.hasPin ? ' · ПИН назначен' : ''}</span></button>)}</div> : <Empty title="Сотрудников пока нет" />}</div>
      <form className="w-panel w-form" key={formKey} onSubmit={(event) => {
        event.preventDefault(); const input = values(event);
        void run(async () => { const result = await command<{ message: string }>('staff.save', input); setNote(result.message); setStaff(await query<Staff[]>({ view: 'staff' })); setFormKey(formKey + 1); });
      }}><h2>{person ? 'Редактирование сотрудника' : 'Новый сотрудник'}</h2>
        <label>Имя сотрудника<input name="name" required maxLength={40} defaultValue={person?.name} /></label><label>Код во внешней системе<input name="code" required maxLength={50} readOnly={!!person} defaultValue={person?.code} /></label>
        <label>Почта зарегистрированного сотрудника<input name="email" type="email" autoComplete="off" defaultValue={person?.email} /></label>
        <label>ПИН сотрудника<input name="pin" type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="new-password" placeholder="6 цифр" /></label>
        <button type="submit" className="w-primary">Сохранить сотрудника</button>{note && <p role="status">{note}</p>}
      </form></div>}
    {section === 'discount' && <><label className="w-point-select">Точка<select value={point} onChange={(event) => { setPoint(event.target.value); setProgram(undefined); setFormKey(formKey + 1); setNote(''); }}>
      {points.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      {point ? <div className="w-admin-columns"><form className="w-panel w-form" key={`program-${formKey}`} onSubmit={(event) => {
        event.preventDefault(); const input = values(event);
        void run(async () => { const result = await command<{ message: string }>('discount.save', { point, kind: 'program', name: input.name, percent: Number(input.percent) }); await loadCards(point); setNote(result.message); });
      }}><h2>Программы скидок</h2>{programs.map((item) => <button key={item.id} type="button" onClick={() => { setProgram(item); setFormKey(formKey + 1); }}>{item.name} · {item.percent}%</button>)}
        <button type="button" onClick={() => { setProgram(undefined); setFormKey(formKey + 1); }}>＋ Новая программа</button>
        <label>Название программы<input name="name" required readOnly={!!program} defaultValue={program?.name} /></label><label>Процент скидки<input name="percent" type="number" min="0" max="100" step="any" required defaultValue={program?.percent} /></label><button type="submit" className="w-primary">Сохранить программу</button>
      </form><form className="w-panel w-form" key={`cards-${formKey}`} onSubmit={(event) => {
        event.preventDefault(); const input = values(event);
        void run(async () => { const result = await command<{ message: string }>('discount.save', { ...input, point, kind: 'card' }); await loadCards(point); setNote(result.message); setFormKey(formKey + 1); });
      }}><h2>Карты точки</h2>{cards.map((item) => <p className="w-row w-between" key={item.id}><strong>{item.token}</strong><span className="w-muted">{item.name} · {item.percent}%</span></p>)}
        <label>Номер выпущенной карты<input name="number" required maxLength={100} /></label><label>Программа скидок<select name="program" required><option value="">Выберите программу</option>{programs.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button type="submit" className="w-primary" disabled={!programs.length}>Сохранить карту</button></form></div> : <Empty title="Сначала настройте точку" />}{note && <p role="status">{note}</p>}
    </>}
  </section>;
}
