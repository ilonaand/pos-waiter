# REST API внешней системы для «Рабочего места официанта»

Спецификация-приложение к постановке. Описывает операции, которые должна предоставлять
внешняя система заведения (POS/ERP) для обмена с приложением официанта.

## Общие правила

- Базовый адрес настраивается для точки обслуживания; все пути начинаются с `/api`.
- Доступ по статическому ключу: для GET — параметр `token` в адресе, для POST — поле
  `apiToken` в корне тела. Ключ хранится в настройках точки обслуживания (см. постановку).
- Любой ответ — обертка:
  ```json
  { "ok": true,  "data": { ... } }
  { "ok": false, "error": { "code", "message", "details?" }, "data?": { ... } }
  ```
  Тексты `error.message` — на русском. Статус HTTP — 200 для всех ответов, кроме неверного
  ключа: 401 с `UNAUTHORIZED` («Доступ запрещён»).
- Ошибки: `VALIDATION` (некорректный запрос), `NOT_FOUND` (не найдено), `SYNC_FAILED`
  (внутренний сбой), `ORDER_CLOSED` (недостижим в текущей версии — оставлен для
  совместимости). Для ошибок строки заказа в `details.lines[]` передается
  `{ index, lineId, code, message }`.

## Два вида идентификаторов

- **Коды внешней системы** — `orderid`, `lineid`, `goodId`, `priceListId`, `tableId` и т.п.:
  это идентификаторы сущностей во внешней системе. В приложении они хранятся в полях
  `internalCode`.
- **Коды приложения** — `mongoOrderId`, `mongoLineId`: идентификаторы записей приложения.
  Передаются только во входных данных операций create/update, чтобы связать черновик
  приложения с заказом внешней системы. В ответе `mongoLineId` возвращается строкам, чтобы
  приложение сопоставило строки.

## Операции

### 1. Меню на сегодня

`GET /api/pos/menus/today?token=…`

Возвращает все справочники одним пакетом для построения карты зала и меню:

```json
{ "ok": true, "data": {
    "meta": { "generatedAt": "…", "menuDocumentKey": 5, "logicDate": "2026-06-24" },
    "units":              [ { "internalCode": "3000001", "name": "шт" } ],
    "goods":              [ { "internalCode": "101", "name": "Суп", "unitInternalCode": "3000001",
                              "isAssembly": false, "isFractional": false, "disabled": false,
                              "alias": "…", "barcode": "…", "GTIN": "…", "groupInternalCode": "20" } ],
    "goodGroups":         [ { "internalCode": "20", "parentInternalCode": null, "name": "Напитки",
                              "alias": "", "disabled": false } ],
    "goodGroupMemberships": [ { "goodInternalCode": "101", "groupInternalCode": "20", "isPrimary": true } ],
    "priceLists":         [ { "internalCode": "5", "name": "Меню 5", "priceListTypeName": "menu",
                              "navigationHierarchyCode": "menu", "fromDate": "2026-06-24",
                              "toDate": "2026-06-24", "noGroups": false,
                              "alternativeGroups": false, "disabled": false } ],
    "priceListLines":     [ { "internalCode": "501", "priceListInternalCode": "5",
                              "goodInternalCode": "101", "price": 150, "quantity": 1,
                              "sort": 10, "disabled": false } ],
    "restaurantHalls":    [ { "internalCode": "5", "name": "Зал", "canvasWidth": 800, "canvasHeight": 600 } ],
    "restaurantTables":   [ { "internalCode": "12", "hallInternalCode": "5", "number": "12",
                              "shapeCode": "rect", "top": 10, "left": 20, "width": 120,
                              "height": 80, "maxPersonCount": 4, "colorCode": "#fff" } ]
} }
```

- `meta.logicDate` — бизнес-дата текущей смены (`YYYY-MM-DD`); если даты нет — `null`.
- Меню на сегодня отсутствует: `NOT_FOUND` («Menu not found for today»).
- Товар без группы — членство не создается; группы отдаются вместе со всеми предками
  (от корня к потомкам). Группы без имени замещаются кодом.
- Имя прайса всегда «Меню {ключ}»; `isFractional` всегда `false`; алиас товара обрезается
  до 16 символов.
- Залы отдаются только с непустым именем и положительными размерами холста; столы — только
  с номером, положительными размерами и вместимостью; дубликат стола (тот же зал и номер) —
  один, с наименьшим ключом.
- Единица измерения по умолчанию (ключ 3000001) всегда присутствует в списке единиц.

### 2. Список заказов за смену

`GET /api/pos/orders/list?token=…`

Отдает **шапки** заказов (без состава) текущей бизнес-даты смены. Состав передается отдельно
операцией get.

```json
{ "ok": true, "data": {
    "orders": [ {
        "orderid": "1847293", "internalCode": "1847293", "number": "42",
        "orderMode": "waiter", "orderStatus": "active", "paymentStatus": "unpaid",
        "fulfillmentStatus": "new", "syncStatus": "sent",
        "priceListId": "5", "employeeId": "4021", "cardToken": "",
        "openedAt": "2026-06-28T12:40:15",
        "waiterContext": { "restaurantHallId": "5", "tableId": "12", "guestsCount": 3 },
        "sumWithoutDiscount": 100, "sumDiscount": 5, "sumWithDiscount": 95
    } ],
    "meta": { "logicDate": "2026-06-28" }
} }
```

- Отбор — строго по бизнес-дате смены (`USR$LOGICDATE`). Не фильтровать по залу, точке
  или статусу: отбор делает приложение.
- `cardToken` присутствует всегда (пустая строка = карты нет); `syncStatus` всегда `sent`;
  `employeeId` присутствует при заполненном ответственном; `openedAt` — дата и время заказа
  (локальное время, без зоны).

### 3. Один заказ с составом

`GET /api/pos/orders/get?orderid=…&token=…`

`orderid` — идентификатор заказа во внешней системе. Ответ: `data.order` (шапка, как выше)
и `data.lines[]`:

```json
{ "mongoLineId": "…", "lineid": "9001", "internalCode": "9001", "number": "1",
  "status": "in_progress", "goodId": "101", "priceListLineId": "501", "goodName": "Суп",
  "price": 150, "priceSale": 150, "quantity": 2, "vatRate": 0, "taxAmount": 0,
  "sumWithoutDiscount": 300, "sumDiscount": 0, "sumWithDiscount": 300 }
```

- Строки с признаком удаления и нулевым количеством не отдаются; `number` — порядковый
  номер выборки, не бизнес-номер.
- `mongoLineId` присутствует в строке, когда внешняя система сопоставила ее со строкой,
  принятой от приложения ранее; если сопоставить не удалось, поля в строке нет. Приложение
  умеет сопоставлять строки и без этого поля.
- `Заказ не найден`: `NOT_FOUND`.

### 4. Создание заказа (первая передача «в работу»)

`POST /api/pos/orders/create`

```json
{ "apiToken": "…",
  "mongoOrderId": "507f1f77bcf86cd799439011",
  "number": "12.1", "orderMode": "waiter", "priceListId": "5",
  "cardToken": "7829100456",
  "waiterContext": { "restaurantHallId": "5", "tableId": "12", "guestsCount": 2 },
  "employeeId": "4021",
  "lines": [ { "mongoLineId": "…", "lineid": "", "goodId": "101", "priceListLineId": "501",
               "goodName": "Суп", "quantity": 1, "price": 150, "priceSale": 150,
               "sumWithoutDiscount": 150, "sumDiscount": 0, "sumWithDiscount": 150 } ] }
```

- `mongoOrderId` обязателен: по нему внешняя система связывает заказ с черновиком приложения
  (значение сохраняется в описании заказа, обрезается до 180 символов). Повторный create
  с тем же `mongoOrderId` **не создает дубль** — обрабатывается как обновление найденного
  заказа.
- `number` обязателен, не длиннее 20 символов. `priceListId`, `waiterContext.tableId`
  обязательны; `restaurantHallId` принимается, но не используется. `guestsCount < 1`
  трактуется как 1. `employeeId` необязателен (ответственный); несуществующий — ошибка.
- `cardToken`: если поле передано — пустая строка означает «без карты», непустое значение
  должно быть кодом существующей активной карты, иначе ошибка «Скидочная карта не найдена».
- `lines[]` обязателен и непуст. Ошибка любой строки отменяет весь запрос целиком.
- Успех: `data.order` + `data.lines` — текущее состояние заказа из внешней системы после
  сохранения (с кодами `orderid`/`lineid`, статусами и суммами). Отдельного пересчета
  скидок операция не выполняет: в ответе — суммы из базы внешней системы на момент ответа.

### 5. Добавление позиций / смена карты

`POST /api/pos/orders/update`

Тело — как у create, но вместо `number`/`priceListId` передаются `orderid`
(код заказа во внешней системе) и только новые `lines[]`; `priceListId` и номер не нужны.
`lines[]` может быть пустым, если передано поле `cardToken` (смена или снятие карты без
дозаказа).

- Внешняя система **добавляет** каждую строку без проверки «уже есть такой товар» — операция
  не идемпотентна по строкам; повторная доставка удвоит состав.
- `quantity ≤ 0` в строке — ошибка (`INVALID_QUANTITY`); удаление позиций этой операцией
  не предусмотрено.
- Если заказ оплачен или удален — ответ `ok: true` без изменений (текущее состояние в `data`);
  `ORDER_CLOSED` не возвращается.
- Смена ответственного через `employeeId` — разрешена.
- Ответ — как у create: полный актуальный `order` + `lines`.

### Вне контракта

Любые пути и поля, не перечисленные выше (`/sync/init` и прочее), в контракт не входят.
