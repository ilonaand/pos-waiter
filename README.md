# Your independent application

This ordinary Next.js application owns its source, users, roles, settings and MongoDB connection.
The three portable libraries are delivered in `vendor/`; Naytron does not need to run. The YAML
file `app.manifest.yaml` records the application ID, name, default language, starter revision and
archive hashes. It is read-only in Naytron's Files tab. Commit source, the manifest, lockfile and archives to your
own repository. `.env.local`, dependencies and build output stay ignored.
`sourceDirty: true` means the prepared starter/libraries included uncommitted source changes;
the recorded revision is their base commit. Your own app's subsequent history belongs to Git.

## Set up

Custom pages can use `applicationLocale({requested, preferred})` from `@/i18n/server` for query,
profile and application-default locale precedence. For custom POST requests, share an owned
client-safe Zod schema with `defineJsonEndpoint({path,input})` from `@/json-endpoint`; use
`callJsonEndpoint(endpoint, values, {signal?})` in the browser and export
`POST = jsonEndpoint(endpoint, handler, {maxBytes?,status?})` from the matching Next route, using
`@/server/json-endpoint`. The handler receives parsed input and still owns authentication,
permissions and origin checks. Responses remain unknown until validated by the caller; public
failure codes are available on `JsonEndpointError` for localized display.

Use Node 22 or later (tested Node 26.5.0) and pnpm 12.29.0.

1. Run `pnpm install --frozen-lockfile`.
2. Creation already made `.env.local`. If copying/cloning, run `pnpm env:init`; it preserves an
   existing file. Supply **this application's** `MONGODB_URI` and `MONGODB_DATABASE`. The URI must
   be explicit. The database option wins over a database in the URI; use a dedicated database and
   credentials. No configuration is read from Naytron or a parent directory.
3. Retain the generated distinct `app-<id>.localhost` hostname in `NEXTAUTH_URL` and choose a port,
   e.g. `http://app-<id>.localhost:3000`. Keep the generated `NEXTAUTH_SECRET` private. Cookies are
   host-only; different ports on one hostname do not isolate cookies. Your browser must resolve
   `.localhost` to loopback. The server binds only `127.0.0.1`. HTTPS origins use secure cookies;
   HTTPS termination/deployment is outside this local starter.
4. Run `pnpm db:bootstrap`. It explicitly applies strict/error validators and indexes to the four
   declared collections, inserts missing roles/display name and preserves existing records, role
   edits and passwords. Conflicts stop setup; no indexes or data are dropped.
5. Run `pnpm owner:create --email "owner@example.test"` and enter the masked password. For local
   automation use process environment variables `STARTER_OWNER_EMAIL` and `STARTER_OWNER_PASSWORD`.
   Never put passwords in CLI arguments, files or logs. `STARTER_LOCALE=ru` localizes setup output.
   Repeating owner creation preserves its password; a member with that email is a conflict.
6. Run `pnpm check`, `pnpm build`, then `pnpm start --port 3000` (match your configured port).
   Open the configured hostname. To edit source with reload use `pnpm dev --port 3000` separately.

`dev` and `start` never bootstrap or create accounts. Install/check/build need no database or secret.
If optional initial accounts were selected in Naytron, creation already ran `accounts:provision`
after bootstrap: administrator is an `owner`, regular user is a `member`. Sign in with those
application credentials; manual `owner:create` is unnecessary when an administrator was supplied.
With blank creation fields, public signup and manual owner creation work as before. Provisioning
uses private, transient prepared hashes supplied by the creator; operators do not configure
`STARTER_INITIAL_ACCOUNTS_SECRET`. Repeating provisioning recognizes reserved IDs/emails and never
resets a matching account's password or roles. Conflicting identities stop setup without adopting
or updating another user.
Requests connect lazily; configuration/database/setup errors give a bounded remedy on screen.
`GET /api/health/ready` checks configuration and baseline database readiness without writes. It
returns only application identity, readiness and a safe error code. It also works without Naytron;
when a runner supplies `NAYTRON_LAUNCH_ID`, the response includes that launch identity.
Public signup creates a member. Email verification, delivery and password recovery are not included.
Public signup requires at least 12 characters. For initial accounts created in Builder,
12 characters are recommended and any nonempty password is accepted within the same
72-byte UTF-8 limit. Spaces are allowed.

For same-origin browser mutations, call `requireSameOrigin(request)` from
`@/server/config` inside the handler. It checks the configured public `NEXTAUTH_URL`, including
the application's owned hostname and port. Do not compare Origin to `request.url`: Next may
construct that URL with its internal loopback hostname. Host and forwarded headers are not a
trusted substitute. Missing and foreign Origins are rejected. External integration endpoints
use their separately declared authentication policy.

## TypeScript toolchain

`pnpm exec tsc --version` reports TypeScript 7.0.2. The native compiler is installed
as `@typescript/native`; the `typescript` dependency aliases Microsoft's official
`@typescript/typescript6` compatibility package for tools that need the compiler
API. It supplies `tsc6` without competing for the native `tsc` command. Keep both
dependencies when maintaining this application. Next's own compiler discovery may
use the compatibility CLI; the application `check` command uses the native CLI.

## Authentication and permissions

NextAuth v4 Credentials/JWT sessions use bcrypt cost 12. Every settings operation reloads the
current user and roles and evaluates the portable permission descriptors. Members can change their
own private setting and read the app name; owners can also change the app name. Private-setting
queries always constrain `userId` to the session principal, including owners. Unknown role/ownership
fields are rejected. There is no user/role CRUD API. Server DTOs contain no password hash.

English/Russian are available on `/login` and `/signup` and in the saved home preference. An
unsupported locale falls back to English. Add languages through `src/i18n/dictionaries.ts`.

## Standard data pages

Register ordinary data pages in `src/data-pages.ts` and leave `src/components/data-pages/registry.tsx`
empty. `/data/<page-id>` uses StandardDataPage with the entity lifecycle and displays
`context.notify` messages. Use client entity methods for pre-save calculations. A datetime
field with `calendarTime: true` preserves calendar and clock components in UTC storage slots.
Use `timeOptional: true` to accept a date alone as midnight. Reserve component registration for
custom UI beyond the standard form. The route scopes its locale and selected record ID for
StandardDataPage, including through wrappers that omit these props. Explicit props win; a different
embedded page ID never inherits the route selection.

For manually registered standard pages, run `pnpm forms:prepare` once before using Designer.
This explicit command derives the current layout into `src/forms/<page-id>.form.json` and adds
its static import/registration. It uses no model, preserves existing registered forms and reports
collisions with unregistered authored files. Review the ordinary Git diff. Repeating the command
does not regenerate registered forms. Builder generation uses the same preparation function.
Application startup does not rewrite project source.

Designer saves repository form JSON in development. Record drafts and undo history remain intact
while editing a layout; saving a layout does not save the business record. Production renders the
statically imported built form and rejects design writes. Publish a form change by rebuilding.

For server-owned initial values, register `beforeCreate(context, values)` under the page ID in
`src/server/data-page-extensions.ts`. Return a patch of declared fields: the runtime applies it
after authorization/input/reference checks and performs one fully validated save and public
read-back. Do not save inside this callback. It does not run for updates or when a custom
`create` is registered. Keys cannot be `_id`, unknown, dotted or operators; private values stay
private. Field values are application policy, never inferred from names. Client initialization
only supplies displayed suggestions and does not replace trusted server initialization.

For custom persistence or transactions, register `create(context, values)` under the page ID in
`src/server/data-page-extensions.ts`. Context supplies authenticated `user`, registered `page`,
`entity`, `model` and `db`. Declare `operations.createFields` for client input. The standard endpoint
validates permission, allowed fields and references first. Your handler initializes and saves the
complete model (including any transaction), then returns `{id: String(record._id)}`. The runtime
only performs public read-back; it never saves again. Without a handler, ordinary CRUD and model
defaults apply. Updates retain their ordinary path. `beforeSubmit` is a client hook, not a server
creation hook. Additional entities accessed by custom code require their own authorization.

A page can provide `titles`, and each column `labels`, as locale-to-text maps alongside its string
fallback. Standard headings, filters, column customization and record titles resolve them with the
same exact locale / language / fallback convention as record fields. No wrapper is needed for this.

StandardDataPage uses `httpDataPageAdapter(url)` from `@gdmn/data-ui`; custom wrappers can compose it
instead of copying the HTTP protocol. DataPage keeps the loaded shared design for editing and
applies `effectiveRecordDesign(definition, design, locale)` only for display. Fields marked
`labelSource: 'definition'` use the current definition's caption by field name. `placeholderSource`
works likewise; options support `labelSource` by strictly typed value. `labels`/`placeholders`
maps provide intentional locale variants with exact locale → language → literal fallback.
Definition source markers use the current definition's map; no marker means the saved field owns
its text. Designer text edits become literal overrides. `definitionFromEntity` marks defaults;
do not save translated presentation back over the shared base design.

## Entity method registration

Entity handlers are discovered at the exact paths
`src/entity-methods/<namespace>/<Entity>/client.ts` and
`src/entity-methods/<namespace>/<Entity>/server.ts`. Export a literal
`handlers` array containing `defineEntityHandler(...)` calls from
`@gdmn/db-er/methods`; the handler's `entity` must match `<namespace>:<Entity>`.
A standalone named handler export or a file in another directory does not register it.

For the built-in browser `beforeSubmit` hook, import `beforeSubmit` from
`@gdmn/db-er/methods` and use it as the handler's `method` in `client.ts`.
Custom method declarations belong in the sibling `contracts.ts`; keep their
client/server environment consistent with the handler. Read the installed method
types for the input, result and context contracts. Use an explicit `MethodRecord`
type when copying a generic record and accessing its application fields.

`pnpm methods:prepare` runs during check/build and reports the registered handler
count. Inspect `src/generated/entity-methods.client.ts` or `.server.ts` to confirm
registration. These generated registries are service-owned; edit the canonical
handler source, not the registry. Registration and compilation do not establish
that a hook ran; exercise the relevant action in the application.

## Verify the application

`pnpm test` checks ER constraints, input, permissions and origin configuration without MongoDB.
The maintainer's `test:integration` creates two disposable apps/databases and invokes this app's
`pnpm test:acceptance`. It requires an explicit test endpoint and an installed Chrome/Edge browser.
It checks production HTTP/browser behavior and persisted readback, then restart and development
reload. It does not read Naytron configuration. Do not point acceptance at an existing database.

## Настройка по-русски

Установите зависимости: `pnpm install --frozen-lockfile`. Настройте `.env.local` только для этого
приложения: MongoDB, имя отдельной базы, уникальный адрес `app-<id>.localhost` и секрет сессии.
При копировании репозитория `pnpm env:init` создаёт файл, не заменяя существующий.
Выполните `pnpm db:bootstrap`, затем `pnpm owner:create --email "owner@example.test"` со скрытым
вводом пароля. Для русских сообщений команд задайте `STARTER_LOCALE=ru` в окружении процесса.
Существующие данные и пароли сохраняются при повторном запуске настройки.
Проверьте и соберите: `pnpm check`, `pnpm build`. Запустите `pnpm start --port 3000`, указав этот же
порт в `NEXTAUTH_URL`, и откройте настроенный адрес. Для разработки: `pnpm dev --port 3000`.
Регистрация создаёт участника; подтверждение почты и восстановление пароля в шаблон не входят.
Если при создании в Naytron были указаны начальные учётные записи, они уже созданы: администратор
получает роль `owner`, обычный пользователь — `member`. Войдите с указанными данными приложения.
Пустые поля сохраняют регистрацию и ручную команду `owner:create`. Повторная подготовка не меняет
пароли и роли существующих учётных записей; переменную `STARTER_INITIAL_ACCOUNTS_SECRET` настраивать
не нужно — это временный внутренний ввод команды.
`GET /api/health/ready` проверяет настройки и готовность базы без записи данных. Маршрут работает
без Naytron; при запуске через сервер возвращает также переданный `NAYTRON_LAUNCH_ID`.

## Explicit application checks in Builder 3

Code → Checks lists application-owned `src/verification/<name>.check.ts` modules, where `<name>`
uses letters, digits, `_` or `-` (up to 80 characters). Stop the application first.
Select a scenario and click Run check. This checks and builds the current source, then starts an isolated production host on an allocated
local port; it does not run arbitrary shell commands or automatically retry business failures.
Checks never change compiler completion. “Repair in Chat” prepares a message for you to send.

Each module exports `async function verify({origin, evidenceDirectory})`. `origin` is the actual
temporary application URL. `evidenceDirectory` is private application-owned verification storage
outside source control. Use the application's installed dependencies. A scenario owns its login,
test data and cleanup; keep fixture credentials in the application's ignored `.env.local` and read
them through `process.env`. No scenario or credentials are supplied implicitly. Treat a login
redirect or absent fixture as unavailable, not as a successful application test.

Return a JSON-compatible object (16 KiB maximum):

```ts
return {
  authentication: 'authenticated', // or 'not-required' / 'unavailable'
  visitedPaths: ['/'], // actual relative paths, without queries, cookies or tokens; max 20
  assertions: [
    {
      title: 'The tested interaction produces the expected result', // max 400 chars
      status: 'passed', // or 'failed' / 'unavailable'
      category: 'application', // or 'driver' / 'environment'
      path: '/', // optional actual request/page path
      // httpStatus: 200, errorCode: 'application_error' (optional public code only)
    },
  ], // max 50
  artifacts: ['page.png'], // up to 20 flat names in evidenceDirectory: png/jpg/webp/json/txt
};
```

Execution is limited to five minutes and can be cancelled. Only this host and its descendants are
stopped. Output is capped at 16 KiB and known environment secrets are redacted. Do not log private
records or include credentials in assertion titles. During this host run, the starter's public-error
wrapper captures bounded exception names/codes/stack frames; exception messages and request bodies
are omitted. Application-owned Server Actions can call `publicError` at their error boundary.
The Code tab shows these diagnostics separately from local output. Explicit Chat repair receives
only a bounded structured report, never raw output or fixture configuration. A result records its
source revision and is marked outdated when source changes; it is not silently rerun.

Standard data pages use the shared `@gdmn/data-chat` panel and this application's own guarded
`/api/data/<pageId>/chat` endpoint. Chat does not contact Naytron. Configure server-only
`DATA_CHAT_BASE_URL` (an OpenAI-compatible API base such as a provider's `/v1`),
`DATA_CHAT_API_KEY`, `DATA_CHAT_MODEL` and `DATA_CHAT_MAX_TURN_USD` in local operator configuration.
No provider credentials are copied from Builder or exposed through `NEXT_PUBLIC_*` variables.
Missing configuration leaves ordinary data operations available and shows a localized remedy.

For measured cost, configure this model's `DATA_CHAT_INPUT_USD_PER_MILLION`,
`DATA_CHAT_OUTPUT_USD_PER_MILLION` and optionally `DATA_CHAT_CACHED_USD_PER_MILLION`, or use a
provider that returns a settled usage cost. Unknown charge stays unknown and stops automatic
follow-up. A settled ceiling blocks the next exchange; it does not interrupt an admitted request.
Each turn has at most four exchanges, 32 tools per exchange, 90 seconds, 16 KiB of user text,
128 KiB of client state and a 1 MiB provider response. Tool outcomes are capped at 16 KiB with
an outline and remedy. Draft assistance uses the same field handlers as manual edits and never
saves a record. Delete requires the application's confirmation; provider text cannot confirm it.

Authenticated MongoDB history is created lazily, isolated by actor/application/page/record and
relationship scope, and hidden when that actor's rights change. It can reopen after restart or be
cleared without changing business records. Public MongoDB chat additionally requires explicit
`DATA_CHAT_ALLOW_PUBLIC=true`; its anonymous history lives in that browser's session storage.
No-services applications contain no entity data chat. Operator configuration never grants rights.

`DataPageHandlers` and `DataPageOperations` from `@gdmn/data-ui` couple the standard HTTP adapter to
the actual starter handler map through TypeScript. Runtime functions still validate unknown request
data and authorization. Custom app calls may instead use ordinary typed server functions/actions;
neither approach proves business behavior, so exercise the real registered UI and authenticated route.

В Builder 3 откройте Code → Checks, выберите модуль `src/verification/<name>.check.ts` и запустите
проверку после сборки и остановки приложения. Проверка сама входит в приложение с локальными
тестовыми данными и возвращает фактические результаты. Ошибка бизнес-логики сохраняет собранное
приложение; кнопка исправления готовит сообщение в Chat. Учётные данные хранятся в `.env.local`,
не передаются модели и не включаются в исходники. После изменения кода результат помечается как
устаревший. Проверка не запускается повторно без явного действия пользователя.

## Application home

Set `startScreen` in application-owned `src/application-navigation.ts` to an existing
`route:<path>`, `page:<id>` or `entity:<namespace>:<name>`. Register an authored home
as an ordinary non-root route; a data-page home needs no wrapper. Keep the supplied
root entry resolver. Without a usable default, one accessible application destination
opens directly; several produce a localized directory; zero produce an empty state.
`presentation` and per-route `routes` select the existing sidebar/custom layout.
The root directory always uses the normal shell. Service-free applications author
`src/app/page.tsx` directly and do not install navigation just for a home selector.

User and role startup choices take precedence over the application default. Account
settings are at `/profile`; custom pages retain compact profile/logout controls.

## Обмен с внешней системой

В рабочем месте (`/waiter`) первый пользователь, зарегистрировавшийся через форму приложения,
открывает «Администрирование» → «Настройки точки». Здесь задаются название, тип, базовый
адрес HTTP(S), статический ключ POS и таймаут не меньше 60 секунд. Для подключений с большим
таймаутом используется сохранённое значение. «Проверить связь» запрашивает меню. Ответ об
отсутствии меню подтверждает доступ к серверу. При сохранении настроек выполняется обновление;
если связь недоступна, настройки остаются сохранёнными. Ключ хранится на сервере, зашифрован
с использованием секрета приложения: при замене секрета укажите ключ точки заново.

Все маршруты ниже относятся к внешней системе. В GET ключ передаётся параметром `token`, в POST —
полем `apiToken` верхнего уровня JSON. Успех: `{ "ok": true, "data": ... }`. Ошибка:
`{ "ok": false, "error": { "code", "message", "details?" } }`; неверный ключ — HTTP 401.
Полный формат полей и запросов: [rest-api-spec.md](doc/spec/rest-api-spec.md).

| Маршрут | Запрос и ответ | Что делает рабочее место |
| --- | --- | --- |
| `GET /api/pos/menus/today` | Возвращает `meta.logicDate`, единицы, товары, группы и членство, меню, цены, залы и столы. | Сохраняет в общей модели POS. При повторе блюда в одном меню оставляет первую строку и сообщает число пропусков. `NOT_FOUND` означает, что на сегодня меню нет. |
| `GET /api/pos/orders/list` | Возвращает `meta.logicDate` и шапки заказов смены: источник, внешний код, номер, меню, ответственного, стол, состояние и суммы. | Сопоставляет заказы со столами выбранной точки. Кассовые заказы открываются только для чтения. |
| `GET /api/pos/orders/get` | Параметр `orderid`. Возвращает шапку и строки с внешними кодами, количеством, состоянием и суммами. | Сверяет переданный заказ и сопоставляет строки. `NOT_FOUND` отменяет локальную копию; потеря связи её не удаляет. Пустой состав блокирует изменения во внешней системе. |
| `POST /api/pos/orders/create` | `mongoOrderId`, `number`, `orderMode`, `priceListId`, `waiterContext`, `employeeId` при наличии, `cardToken`, непустой `lines`. | Сохраняет черновик перед запросом; применяет внешний номер, коды строк, статусы и суммы ответа. |
| `POST /api/pos/orders/update` | `orderid`, `mongoOrderId`, `waiterContext`, `employeeId` при наличии, `cardToken`, только новые `lines`; для смены карты массив может быть пустым. | Применяет полный ответ. При потере ответа сверяет состав перед любым новым действием: спорные строки автоматически не отправляет повторно. |

Обе операции передачи возвращают `data.order` и `data.lines`. Строка запроса содержит
`mongoLineId`, пустой `lineid`, `goodId`, `priceListLineId`, название, количество, цены и суммы.
Комментарии к блюдам сохраняются в общей записи заказа; контракты create/update не содержат поля для комментария.
Строка ответа содержит внешний `lineid`, `mongoLineId` при наличии, статус, количество, НДС и
суммы. Официант видит скидку и итог, полученные от POS; процент программы служит подсказкой.
При старте и ручном обновлении каталог и список запрашиваются независимо. Частичный результат
показывается сразу, перед отправкой требуется полная сверка. Бизнес-дата хранится в настройках точки.

### Record changes and transactions

Use the application MongoDB connection for both structure setup and runtime. It must be able to create collections, configure validators and indexes and read and write application data.

Use registered models for writes. They reject changes to append-only records and enforce state-dependent immutable fields. Direct driver writes bypass those application rules. Plain append-only inserts work without a replica set. State-dependent checks and multi-record transactions require a transaction-capable MongoDB deployment.

For an atomic operation, call startDatabaseSession(), use session.withTransaction(), pass that session to every read and write in order, and end it in finally. Let errors propagate. A rejected rule aborts the transaction. Use standard model methods for constrained records. For state-dependent changes, split batches larger than 1,000 records and avoid upserts and validator bypass.
