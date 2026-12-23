import { join } from 'node:path';
import type { BrowserContext, Locator, Page } from 'playwright-core';
import { posFixture } from './waiter-pos-fixture';

type Observation = { title: string; status: 'passed' | 'failed' | 'unavailable'; category: 'application' | 'driver' | 'environment'; path?: string; request?: string; httpStatus?: number; detail?: string };
export async function verify({ page, context, origin, evidenceDirectory }: { page: Page; context: BrowserContext; origin: string; evidenceDirectory: string }) {
  const fixture = await posFixture();
  const assertions: Observation[] = [];
  const artifacts: string[] = [];
  const visitedPaths = ['/waiter/sign-in'];
  let stage = 'Вход впервые зарегистрированного администратора';
  let lastRequest: { request: string; httpStatus: number } | undefined;
  let sequence = 0;
  const requests = new Map<string, string>();
  await context.route('**/api/waiter**', async (route) => {
    const id = `waiter-${++sequence}`;
    requests.set(route.request().url() + ' ' + route.request().method(), id);
    await route.continue({ headers: { ...route.request().headers(), 'x-naytron-verification-request': id } });
  });
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== '/api/waiter' || response.ok()) return;
    const id = requests.get(response.url() + ' ' + response.request().method());
    if (id) lastRequest = { request: id, httpStatus: response.status() };
  });
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(12000);
  const button = (name: string, exact = true) => page.getByRole('button', { name, exact });
  const click = async (target: Locator) => { await target.scrollIntoViewIfNeeded(); await target.click(); };
  const see = (target: Locator) => target.waitFor({ state: 'visible', timeout: 10000 });
  const text = (value: string, exact = true) => page.getByText(value, { exact });
  const pass = () => assertions.push({ title: stage, status: 'passed', category: 'application', path: '/waiter' });
  const screenshot = async (name: string) => { await page.screenshot({ path: join(evidenceDirectory, name), timeout: 5000 }); artifacts.push(name); };
  const tableCard = (number: string) => page.locator('.w-tables').getByRole('button', { name: new RegExp(`^Стол ${number}\\b`) });
  const appearance = (card: Locator) => card.evaluate((element) => {
    const style = getComputedStyle(element);
    return { style: style.borderTopStyle, width: parseFloat(style.borderTopWidth), border: style.borderTopColor, fill: style.backgroundColor };
  });
  async function checkCount(card: Locator, expected: number) {
    const counter = card.locator('.w-table-count');
    await see(counter.locator('svg'));
    if ((await counter.textContent())?.trim() !== (expected ? String(expected) : '')) {
      throw new Error(`Ожидалось открытых заказов: ${expected}.`);
    }
  }
  async function newDraft(table: string, guests: string) {
    await click(tableCard(table));
    await page.getByLabel('Количество гостей', { exact: true }).fill(guests);
    await click(button('Создать заказ'));
  }
  try {
    await page.goto(origin + '/waiter/sign-in');
    await click(button('Создать учётную запись'));
    await page.getByLabel('Электронная почта').fill('admin-waiter@example.test');
    await page.getByLabel('Пароль', { exact: true }).fill('Local Example Login 1729');
    await click(button('Зарегистрироваться'));
    await page.waitForURL('**/waiter', { timeout: 12000 });
    visitedPaths.push('/waiter');
    await see(text('Точка не настроена', false));
    await see(button('Администрирование'));
    pass();
    stage = 'Настройка точки с нуля, проверка связи и импорт меню с одной пропущенной строкой';
    await click(button('Администрирование'));
    await page.getByLabel('Название точки').fill('Кафе на Площади');
    await page.getByLabel('Тип точки').selectOption('cafe');
    await page.getByLabel('Адрес внешней системы').fill(fixture.address);
    await page.getByLabel('Ключ доступа').fill(fixture.token);
    await click(button('Проверить связь'));
    await see(text('Связь установлена. Меню получено.'));
    await click(button('Сохранить настройки'));
    await see(text('Повторных строк пропущено: 1.', false));
    await see(tableCard('12'));
    pass();
    stage = 'На карте видны иконка, открытые заказы и время; закрытые заказы не считаются';
    await see(tableCard('12').getByText('Свободен', { exact: true }));
    await checkCount(tableCard('12'), 0);
    await checkCount(tableCard('13'), 1);
    await see(tableCard('14').getByText('Свободен', { exact: true }));
    await checkCount(tableCard('14'), 0);
    await see(tableCard('15').getByText('Занят', { exact: true }));
    await checkCount(tableCard('15'), 1);
    const orderTime = tableCard('13').locator('time');
    await see(orderTime);
    const countColor = await tableCard('13').locator('.w-table-count').evaluate((element) => getComputedStyle(element).color);
    const timeColor = await orderTime.evaluate((element) => getComputedStyle(element).color);
    if (countColor !== timeColor || !/^rgb\((\d+), \1, \1\)$/.test(timeColor) || timeColor === 'rgb(255, 255, 255)') {
      throw new Error('Счётчик и время должны отображаться одинаковым серым цветом.');
    }
    const timeFits = await orderTime.evaluate((element) => {
      const time = element as HTMLTimeElement;
      const opened = new Date(time.dateTime);
      const expected = [opened.getHours(), opened.getMinutes()].map((value) => String(value).padStart(2, '0')).join(':');
      const card = time.closest('button')?.getBoundingClientRect();
      const label = time.getBoundingClientRect();
      return !!card && /^\d{2}:\d{2}$/.test(expected) && time.textContent === expected &&
        getComputedStyle(time).whiteSpace === 'nowrap' && time.scrollWidth <= time.clientWidth &&
        label.left >= card.left && label.right <= card.right && label.top >= card.top && label.bottom <= card.bottom;
    });
    if (!timeFits) throw new Error('На карточке нет времени формирования в формате ЧЧ:ММ либо оно не помещается.');
    pass();
    stage = 'Заказ с кассы выбранной точки открывается с составом только для чтения';
    await click(button('Все заказы'));
    await click(button('С кассы'));
    await click(button('№ К-41', false));
    await see(text('Просмотр заказа'));
    await see(text('Чай'));
    if (await button('В работу').count()) throw new Error('У кассового заказа отображается действие передачи.');
    await click(button('Карта залов'));
    pass();
    stage = 'Пустой черновик 12.1 с двумя гостями переживает перезагрузку страницы';
    await newDraft('12', '2');
    await click(button('Черновик'));
    await see(text('Черновик сохранён.'));
    await page.reload();
    await click(button('Кафе на Площади', false));
    await click(button('Стол 12', false));
    await click(button('Заказ № 12.1', false));
    await see(text('В заказе пока нет блюд'));
    await see(text('СТОЛ 12 · 2 ГОСТ.'));
    await click(button('Назад к списку'));
    pass();
    stage = 'Число рядом с иконкой меняется с 1 на 2 и обратно; черновик показывает дату';
    await checkCount(tableCard('12'), 1);
    await see(tableCard('12').getByText('17 декабря', { exact: true }));
    await click(button('Новый заказ', false));
    await click(button('Создать заказ'));
    await click(button('Черновик'));
    await see(text('Черновик сохранён.'));
    await checkCount(tableCard('12'), 2);
    await click(button('Все заказы'));
    const secondOrder = page.locator('.w-order-grid-row').filter({ has: button('№ 12.2', false) });
    await click(secondOrder.getByRole('button', { name: 'Ещё' }));
    await click(secondOrder.getByRole('button', { name: 'Удалить черновик' }));
    await click(page.getByRole('dialog').getByRole('button', { name: 'Удалить', exact: true }));
    await see(text('Черновик удалён.'));
    await click(button('Карта залов'));
    await checkCount(tableCard('12'), 1);
    pass();
    stage = 'Программа 5% и скидочная карта создаются администратором и доступны в заказе';
    await click(button('Администрирование'));
    await click(button('Карты скидок', false));
    await page.getByLabel('Название программы').fill('Постоянный гость');
    await page.getByLabel('Процент скидки').fill('5');
    await click(button('Сохранить программу'));
    await see(text('Программа скидок сохранена.'));
    await page.getByLabel('Номер выпущенной карты').fill('7829100456');
    await page.locator('select[name="program"]').selectOption({ label: 'Постоянный гость' });
    await click(button('Сохранить карту'));
    await see(text('Карта скидок сохранена.'));
    await click(button('Назад'));
    await click(button('Назад'));
    await click(button('Заказ № 12.1', false));
    await click(button('Добавить скидочную карту'));
    await click(button('7829100456 · Постоянный гость · 5%'));
    await see(text('Скидочная карта в заказе обновлена.'));
    pass();
    stage = 'Первая передача: 100 → 95, внешний номер 42, переданная строка заблокирована';
    await click(button('Первые блюда', false));
    await click(button('Суп 100,00'));
    await see(page.getByRole('complementary', { name: 'Корзина' }).getByText('100,00', { exact: true }).first());
    await click(button('В работу'));
    await see(page.getByRole('dialog', { name: 'Передать заказ в работу?' }));
    await click(button('Передать'));
    await see(text('Заказ передан в работу.'));
    await click(button('Заказ № 42', false));
    await see(text('Передано'));
    await see(page.locator('.w-due').getByText('95,00', { exact: true }));
    if (await page.getByLabel('Количество: Суп').count()) throw new Error('Переданную строку можно редактировать.');
    await screenshot('zakaz-peredan.png');
    pass();
    stage = 'Смена скидочной карты без новых блюд оставляет статус «Передан»';
    await click(button('Снять скидочную карту'));
    await see(text('Скидочная карта в заказе обновлена.'));
    await click(button('В работу'));
    await see(text('Заказ передан в работу.'));
    await see(tableCard('12').getByText('Передан', { exact: true }));
    const cardOnlyUpdates = fixture.requests.filter(({ path }) => path.endsWith('/orders/update'));
    if (cardOnlyUpdates.length !== 1 || cardOnlyUpdates[0].items !== 0 || cardOnlyUpdates[0].card !== '') {
      throw new Error('В POS не передано снятие карты без строк.');
    }
    await click(button('Заказ № 42', false));
    await click(button('Добавить скидочную карту'));
    await click(button('7829100456 · Постоянный гость · 5%'));
    await see(text('Скидочная карта в заказе обновлена.'));
    pass();
    stage = 'Черновик с новым блюдом переводит переданный заказ в «Дозаказ» без отправки в POS';
    await click(button('Напитки', false));
    await click(button('Чай 40,00'));
    await click(button('Черновик'));
    await see(text('Изменения заказа сохранены.'));
    await see(tableCard('12').getByText('Дозаказ', { exact: true }));
    if (fixture.requests.filter(({ path }) => path.endsWith('/orders/update')).length !== cardOnlyUpdates.length) {
      throw new Error('Черновик вызвал отправку в POS.');
    }
    await click(button('Заказ № 42', false));
    await click(button('Удалить: Чай'));
    await click(button('Черновик'));
    await see(tableCard('12').getByText('Передан', { exact: true }));
    pass();
    stage = 'Прямое «В работу» сохраняет «Дозаказ» после ответа POS и обновления; к оплате 133';
    await click(button('Заказ № 42', false));
    await click(button('Напитки', false));
    await click(button('Чай 40,00'));
    await click(button('В работу'));
    await see(text('Заказ передан в работу.'));
    await see(tableCard('12').getByText('Дозаказ', { exact: true }));
    await click(button('Обновить данные'));
    await see(text('Заказы смены обновлены.', false));
    await see(tableCard('12').getByText('Дозаказ', { exact: true }));
    await see(tableCard('13').getByText('Передан', { exact: true }));
    await click(button('Заказ № 42', false));
    await see(page.locator('.w-due').getByText('133,00', { exact: true }));
    const sent = fixture.requests.filter(({ path, items }) => /orders\/(create|update)$/.test(path) && items !== 0);
    if (sent.length !== 2 || sent.some(({ items, card }) => items !== 1 || card !== '7829100456')) throw new Error('Внешняя система получила неожиданный набор новых строк или неверную карту.');
    pass();
    stage = 'Пять статусов на карте: текст в цветах легенды, сплошные рамки и точки только в легенде';
    await click(button('Назад к списку'));
    await newDraft('16', '1');
    await click(button('Черновик'));
    await see(text('Черновик сохранён.'));
    const statuses = [
      { table: '12', label: 'Дозаказ', legendLabel: 'Дозаказ' },
      { table: '13', label: 'Передан', legendLabel: 'Передан' },
      { table: '14', label: 'Свободен', legendLabel: 'Свободен' },
      { table: '15', label: 'Занят', legendLabel: 'Свободен' },
      { table: '16', label: 'Черновик', legendLabel: 'Черновик' },
    ];
    const cards = await Promise.all(statuses.map(({ table }) => appearance(tableCard(table))));
    if (cards.some(({ style, width }) => style !== 'solid' || width === 0 || width !== cards[0].width)) {
      throw new Error('Рамки карточек не одинаковые сплошные.');
    }
    if (new Set(cards.map(({ border }) => border)).size !== cards.length || new Set(cards.map(({ fill }) => fill)).size !== cards.length) {
      throw new Error('Статусы не различаются цветом рамки и фона.');
    }
    const legend = page.locator('.w-legend');
    await see(legend);
    if (await page.locator('.w-table .w-status i').count() || await legend.locator('.w-status i:visible').count() !== 4) {
      throw new Error('Точки статуса должны остаться в нижней легенде и исчезнуть с карточек.');
    }
    for (const { table, label, legendLabel } of statuses) {
      const status = tableCard(table).getByText(label, { exact: true });
      await see(status);
      const color = await status.evaluate((element) => getComputedStyle(element).color);
      const dot = legend.getByText(legendLabel, { exact: true }).locator('i');
      const legendColor = await dot.evaluate((element) => getComputedStyle(element).backgroundColor);
      if (color !== legendColor) throw new Error(`Стол ${table}: цвет «${label}» не совпадает с цветом отметки «${legendLabel}».`);
    }
    await screenshot('karta-zalov.png');
    pass();
    const desktop = page.viewportSize();
    if (desktop) {
      stage = 'Пять надписей помещаются на карточках на небольшом планшете';
      await page.setViewportSize({ width: 768, height: 1024 });
      try {
        for (const { table, label } of statuses) {
          const status = tableCard(table).getByText(label, { exact: true });
          await see(status);
          const fits = await status.evaluate((element) => {
            const card = element.closest('button')?.getBoundingClientRect();
            const bounds = element.getBoundingClientRect();
            return !!card && bounds.left >= card.left && bounds.right <= card.right &&
              bounds.top >= card.top && bounds.bottom <= card.bottom;
          });
          if (!fits) throw new Error(`Стол ${table}: надпись «${label}» выходит за границы карточки.`);
        }
        await screenshot('karta-zalov-planshet.png');
        pass();
      } finally {
        await page.setViewportSize(desktop);
      }
    }
    await click(tableCard('12'));
    await click(button('Заказ № 42', false));
    stage = 'Потерянный ответ дозаказа блокирует повторную отправку спорной строки';
    fixture.loseAddition();
    await click(button('Напитки', false));
    await click(button('Чай 40,00'));
    await click(button('В работу'));
    await see(text('Нужна сверка'));
    if (await button('В работу').isEnabled()) throw new Error('Спорную строку можно повторно передать.');
    await click(button('Удалить спорную позицию'));
    await click(button('Черновик'));
    await see(text('Изменения заказа сохранены.'));
    pass();
    stage = 'После смены даты черновик помечен прошлой сменой, открытый чужой заказ по-прежнему занимает стол';
    fixture.advanceShift();
    await click(button('Обновить данные'));
    await see(text('Заказы смены обновлены.', false));
    await see(tableCard('16').getByText('Прошлая смена · 17 декабря', { exact: true }));
    await checkCount(tableCard('16'), 1);
    await see(tableCard('15').getByText('Занят', { exact: true }));
    await checkCount(tableCard('15'), 1);
    if (await tableCard('15').isEnabled()) throw new Error('Карта позволяет открыть создание заказа на столе с чужим открытым заказом прошлой смены.');
    pass();
    stage = 'При частичном обновлении видно новое меню и отдельную ошибку списка заказов';
    fixture.partial(120);
    await click(button('Обновить данные'));
    await see(text('Список временно недоступен', false));
    await newDraft('14', '1');
    await click(button('Первые блюда', false));
    await click(button('Суп 120,00'));
    await see(page.locator('.w-due').getByText('120,00', { exact: true }));
    await click(button('В работу'));
    await click(button('Передать'));
    await see(text('Передача пока недоступна.', false));
    if (fixture.requests.filter(({ path }) => path.endsWith('/orders/create')).length !== 1) throw new Error('Передача пошла на POS после частичной сверки.');
    pass();
  } catch (error) {
    const alert = await page.getByRole('alert').first().textContent({ timeout: 1000 }).catch(() => null);
    const detail = (alert || (error instanceof Error ? error.message : String(error))).slice(0, 680);
    assertions.push({ title: stage, status: 'failed', category: 'application', path: lastRequest ? '/api/waiter' : '/waiter', ...lastRequest, detail });
    await screenshot('ostanovka-proverki.png').catch(() => {});
  } finally { await fixture.close(); }
  return { authentication: visitedPaths.includes('/waiter') ? 'authenticated' as const : 'unavailable' as const, visitedPaths, assertions, artifacts };
}
