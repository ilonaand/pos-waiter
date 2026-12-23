import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { posFixture } from './waiter-pos-fixture';

type Assertion = { title: string; status: 'passed' | 'failed'; category: 'application' | 'driver'; path: string; detail?: string };

export async function verify({ page, origin, evidenceDirectory }: { page: Page; origin: string; evidenceDirectory: string }) {
  const pos = await posFixture({ secondHall: true });
  const visitedPaths = ['/waiter/sign-in'];
  const assertions: Assertion[] = [];
  const artifacts: string[] = [];
  let stage = 'Подготовка точки и открытых заказов';
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(12000);
  const button = (name: string, exact = true) => page.getByRole('button', { name, exact });
  const table = (number: string) => page.locator('.w-tables').getByRole('button', { name: new RegExp(`^Стол ${number}\\b`) });
  const see = (target: Locator) => target.waitFor({ state: 'visible' });
  const click = async (target: Locator) => { await target.scrollIntoViewIfNeeded(); await target.click(); };
  const pass = () => assertions.push({ title: stage, status: 'passed', category: 'application', path: '/waiter' });
  const list = page.getByRole('region', { name: 'Все заказы' });
  const allOrders = ['42', '15.1', 'К-41', '14.1', '14.2', '14.3', '14.4', 'К-18'];
  async function expectOrders(...numbers: string[]) {
    if (numbers.length) await see(list.getByText(`№ ${numbers[0]}`, { exact: true }));
    else await see(list.getByText('Заказов пока нет', { exact: true }));
    const actual = await list.locator('.w-order-number strong').allTextContents();
    const expected = numbers.map((number) => `№ ${number}`);
    if (actual.sort().join('|') !== expected.sort().join('|')) {
      throw new Error(`В списке: ${actual.join(', ') || 'пусто'}. Ожидалось: ${expected.join(', ') || 'пусто'}.`);
    }
  }
  async function screenshot(name: string) {
    await page.screenshot({ path: join(evidenceDirectory, name), timeout: 5000 });
    artifacts.push(name);
  }
  async function expectCard(number: string, status: string, when: 'time' | 'previous' | 'free') {
    const card = table(number);
    await see(card.getByText(status, { exact: true }));
    const counter = card.locator('.w-table-count');
    const label = card.locator('time');
    if (when === 'free') {
      if ((await counter.textContent())?.trim() || await label.count() || !await card.isEnabled()) {
        throw new Error(`Стол ${number} содержит следы старого заказа или недоступен.`);
      }
      return;
    }
    await see(label);
    const actual = await label.evaluate((element, previous) => {
      const time = element as HTMLTimeElement;
      const formed = new Date(time.dateTime);
      const expected = previous
        ? `Прошлая смена · ${formed.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}`
        : formed.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
      return { label: time.textContent, expected };
    }, when === 'previous');
    if (actual.label !== actual.expected || (await counter.textContent())?.trim() !== '1') {
      throw new Error(`Стол ${number}: ожидалось «${actual.expected}» и один заказ, показано «${actual.label}».`);
    }
    if (status === 'Занят' && await card.isEnabled()) throw new Error(`Стол ${number} с чужим актуальным заказом доступен.`);
  }
  async function advanceShift(nextDay?: string) {
    pos.advanceShift(nextDay);
    await click(button('Обновить данные'));
    await see(page.getByText('Заказы смены обновлены.', { exact: false }));
  }
  try {
    await page.goto(origin + '/waiter/sign-in');
    await click(button('Создать учётную запись'));
    await page.getByLabel('Электронная почта').fill('hall-shift@example.test');
    await page.getByLabel('Пароль', { exact: true }).fill('Hall Shift Example 2026');
    await click(button('Зарегистрироваться'));
    await page.waitForURL('**/waiter');
    visitedPaths.push('/waiter');
    await click(button('Администрирование'));
    await page.getByLabel('Название точки').fill('Кафе на Площади');
    await page.getByLabel('Тип точки').selectOption('cafe');
    await page.getByLabel('Адрес внешней системы').fill(pos.address);
    await page.getByLabel('Ключ доступа').fill(pos.token);
    await click(button('Сохранить настройки'));
    await see(table('12'));
    await click(table('12'));
    await click(button('Создать заказ'));
    await click(button('Первые блюда', false));
    await click(button('Суп 100,00'));
    await click(button('В работу'));
    await click(button('Передать'));
    await see(page.getByText('Заказ передан в работу.', { exact: true }));

    stage = 'Текущая бизнес-дата: переданный, кассовый и чужой открытые заказы показывают ЧЧ:ММ';
    await expectCard('12', 'Передан', 'time');
    await expectCard('13', 'Передан', 'time');
    await expectCard('15', 'Занят', 'time');
    pass();

    stage = 'Без фильтров видны свои, чужие и кассовые заказы текущей бизнес-даты';
    await click(button('Все заказы'));
    await expectOrders(...allOrders);
    const foreign = list.locator('.w-order-grid-row').filter({ has: page.getByText('№ 15.1', { exact: true }) });
    await see(foreign);
    if (await foreign.getByRole('button').count()) throw new Error('У чужого заказа видны действия.');
    pass();
    await screenshot('vse-zakazy-tekuschey-smeny.png');

    stage = 'Фильтры источника, зала и статусов сужают список текущей смены; сброс возвращает все заказы';
    await click(button('Мои заказы'));
    await expectOrders('42');
    await click(button('С кассы'));
    await expectOrders('К-41', '14.1', '14.2', '14.3', '14.4', 'К-18');
    await list.getByRole('combobox', { name: 'Фильтр по залу' }).selectOption({ label: 'Терраса' });
    await expectOrders('К-18');
    await click(list.getByText('Все статусы', { exact: true }));
    const sent = list.getByRole('checkbox', { name: 'Передан', exact: true });
    const done = list.getByRole('checkbox', { name: 'Выдан', exact: true });
    await sent.check();
    await expectOrders();
    await done.check();
    await expectOrders('К-18');
    await click(list.getByText('Статусы: 2', { exact: true }));
    await click(button('Сбросить'));
    await expectOrders(...allOrders);
    pass();

    stage = 'После смены бизнес-даты вчерашние заказы исчезают из списка, в том числе под фильтрами источника';
    await advanceShift();
    await expectOrders();
    for (const filter of ['Мои заказы', 'С кассы']) {
      await click(button(filter));
      await expectOrders();
    }
    await click(button('Сбросить'));
    pass();

    stage = 'Вчерашняя бизнес-дата: столы остаются заняты, дата видна у «Передан», «Дозаказ» и «Занят»';
    await click(button('Карта залов'));
    await expectCard('12', 'Передан', 'previous');
    await expectCard('13', 'Передан', 'previous');
    await expectCard('15', 'Занят', 'previous');
    await click(table('12'));
    await click(button('Заказ № 42', false));
    await click(button('Напитки', false));
    await click(button('Чай 40,00'));
    await click(button('Черновик'));
    await see(page.getByText('Изменения заказа сохранены.', { exact: true }));
    await expectCard('12', 'Дозаказ', 'previous');
    pass();
    await screenshot('karta-proshlaya-smena.png');

    stage = 'Заказы двухдневной давности убраны с карты и из списка';
    await advanceShift('2026-12-19');
    for (const number of ['12', '13', '15']) await expectCard(number, 'Свободен', 'free');
    await see(page.getByRole('complementary', { name: 'Заказы выбранного стола' }).getByText('Открытых заказов за столом нет.'));
    await screenshot('karta-stoly-svobodny.png');
    await click(button('Все заказы'));
    await expectOrders();
    pass();

    stage = 'Новый черновик виден на карте и в списке; старый чужой заказ на том же столе скрыт';
    await click(button('Карта залов'));
    await click(table('15'));
    await page.getByLabel('Количество гостей', { exact: true }).fill('2');
    await click(button('Создать заказ'));
    await click(button('Черновик'));
    await see(page.getByText('Черновик сохранён.', { exact: true }));
    await expectCard('15', 'Черновик', 'time');
    const draft = page.getByRole('complementary', { name: 'Заказы выбранного стола' }).getByRole('button', { name: /Заказ № 15\./ });
    const number = (await draft.locator('strong').first().textContent())?.replace('Заказ № ', '');
    if (!number) throw new Error('Не удалось прочитать номер нового черновика.');
    await click(draft);
    await see(page.getByText('СТОЛ 15 · 2 ГОСТ.'));
    await click(button('Все заказы'));
    await expectOrders(number);
    pass();
  } catch (error) {
    const alert = await page.getByRole('alert').first().textContent({ timeout: 700 }).catch(() => null);
    assertions.push({ title: stage, status: 'failed', category: 'application', path: visitedPaths.at(-1) ?? '/waiter', detail: (alert || String(error)).slice(0, 750) });
    await screenshot('karta-proverka-ostanovlena.png').catch(() => {});
  } finally {
    await pos.close();
  }
  return { authentication: visitedPaths.includes('/waiter') ? 'authenticated' as const : 'unavailable' as const, visitedPaths, assertions, artifacts };
}
