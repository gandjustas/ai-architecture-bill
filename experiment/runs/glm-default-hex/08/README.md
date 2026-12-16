# Order Management Service (гексагональная архитектура)

Веб-сервис управления заказами интернет-магазина: Node.js + TypeScript + Express + PostgreSQL.
Цены хранятся в **минорных единицах** — копейках для RUB и центах для USD/EUR (целые числа),
каждая денежная величина несёт явную валюту; плавающая точка в деньгах не участвует.

## Возможности

- регистрация и вход (JWT), роли: `customer`, `manager`, `support`, `admin` (см. «Роли и права»);
- каталог товаров: название, цена в минорных единицах с валютой (`RUB`/`USD`/`EUR`), остаток на складе;
- мультивалютность: заказ оформляется в **одной валюте** (смешивать товары из разных валют нельзя), платёж и refund — в валюте заказа;
- бизнес-правило: заказ нельзя оплатить, если сумма ниже минимума для валюты — **100 RUB / 2 USD / 2 EUR** (применяется к сумме после скидки);
- скидки при оформлении: объёмная 10% (сумма позиций больше порога в валюте заказа) и промокод `SALE20` (20%); не складываются, максимум 50% суммы;
- корзина покупателя (добавление / изменение количества / удаление);
- оформление заказа из корзины с **атомарным списанием остатков**;
- оплата заказа — способ выбирает покупатель: **карта** (шлюз-заглушка, синхронный charge) или **PayPal** (свой API-заглушка, двухшаговый approval flow); платить можно **частями** и разными способами, переплата запрещена;
- отмена заказа с **обязательной причиной** (её передаёт тот, кто отменяет): неоплаченного — с возвратом остатков; оплаченного — с **полным refund через того же провайдера, которым платили**; отмена возможна только пока не начата сборка, и невозможна после доставки;
- этап сборки: admin/manager ставит признак «сборка начата» (`POST /orders/:id/packing`); причина отмены сохраняется в заказе и refund-записи и попадает в уведомление покупателю;
- покупатель видит свои заказы, администратор — все (с фильтром по покупателю).

## Быстрый старт

```bash
# 1. PostgreSQL (или используйте свой сервер)
docker compose up -d

# 2. Зависимости
npm install

# 3. Конфигурация
copy .env.example .env        # Windows (в *nix: cp .env.example .env)
# отредактируйте DATABASE_URL и JWT_SECRET

# 4. Сборка и запуск (схема БД создаётся автоматически при старте)
npm run build
npm start
# или одной командой: npm run dev
```

Требуется Node.js >= 20. Сервис ничего не устанавливает и не запускает сам — все шаги выполняются вручную.

### Переменные окружения

| Переменная     | Назначение                                            |
|----------------|-------------------------------------------------------|
| `PORT`         | HTTP-порт (по умолчанию 3000)                          |
| `DATABASE_URL` | Строка подключения к PostgreSQL                        |
| `JWT_SECRET`   | Секрет для подписи JWT (HS256), минимум 16 символов    |
| `ADMIN_EMAILS` | Список e-mail через запятую: при регистрации такой аккаунт получает роль `admin` |
| `MANAGER_EMAILS` | Список e-mail для роли `manager` (видит все заказы)  |
| `SUPPORT_EMAILS` | Список e-mail для роли `support` (видит все платежи) |

## API

Все ответы об ошибках имеют вид:

```json
{ "error": { "code": "CONFLICT", "message": "...", "details": { ... } } }
```

Коды доменных ошибок маппятся на HTTP: `VALIDATION_ERROR` → 400, `UNAUTHORIZED` → 401,
`FORBIDDEN` → 403, `NOT_FOUND` → 404, `CONFLICT` → 409.

### Роли и права

| Роль | Заказы | Платежи | Отмена чужих заказов | Запуск сборки | Отметка доставки | Создание товаров |
|------|--------|---------|----------------------|---------------|------------------|------------------|
| `customer` | свои | свои | нет (только свои) | — | — | — |
| `manager` | **все** (+ фильтр по покупателю) | свои | нет | **да** | — | — |
| `support` | свои | **все** (+ фильтры по заказу/покупателю) | нет | — | — | — |
| `admin` | все | все | **да** | **да** | да | да |

- Возврат (refund) инициируется только отменой заказа; право отмены — владелец или
  `admin`. Поэтому `support`, хотя и видит все платежи, **не может инициировать возврат**.
- Роль назначается при регистрации по e-mail (переменные `ADMIN_EMAILS`, `MANAGER_EMAILS`,
  `SUPPORT_EMAILS`). Персонал также может покупать и отменять свои заказы как обычный
  покупатель — права ролей аддитивны к покупательским.

| Метод | Путь | Доступ | Описание |
|-------|------|--------|----------|
| GET    | `/health`                     | —        | Проверка живости |
| POST   | `/auth/register`              | —        | Регистрация (`{email, password}`) → токен |
| POST   | `/auth/login`                 | —        | Вход → токен |
| GET    | `/auth/me`                    | bearer   | Текущий субъект (`{actor}`) |
| GET    | `/products?limit&offset`      | —        | Каталог |
| GET    | `/products/:id`               | —        | Товар |
| POST   | `/products`                   | admin    | Создать товар (`{title, description?, priceMinor, currency, stock}`) |
| GET    | `/cart`                       | bearer   | Корзина с текущими ценами и остатками |
| POST   | `/cart/items`                 | bearer   | Добавить товар (`{productId, quantity}`) |
| PATCH  | `/cart/items/:productId`      | bearer   | Изменить количество (`{quantity}`) |
| DELETE | `/cart/items/:productId`      | bearer   | Удалить из корзины |
| POST   | `/orders`                     | bearer   | Оформить заказ из корзины (`{promoCode?}`, напр. `"SALE20"`) |
| GET    | `/orders?limit&offset&userId` | bearer   | Свои заказы; admin/manager — все (+ фильтр `?userId=`) |
| GET    | `/orders/:id`                 | bearer   | Заказ (свой или любой для admin) |
| POST   | `/orders/:id/cancel`          | bearer   | Отмена заказа с причиной (`{reason}`); только пока не начата сборка |
| POST   | `/orders/:id/packing`         | admin, manager | Запустить сборку заказа (после этого отмена невозможна) |
| POST   | `/orders/:id/deliver`         | admin    | Отметить оплаченный заказ доставленным |
| POST   | `/orders/:orderId/payment`    | bearer   | Начать оплату: `{method: 'card', card: {...}, amountMinor?}` или `{method: 'paypal', amountMinor?}` (по умолчанию — весь остаток) |
| POST   | `/payments/paypal/:paymentId/capture` | bearer | PayPal, шаг 2: захват средств после approval |
| GET    | `/payments?limit&offset&orderId&userId` | bearer | Платежи: свои; support/admin — все (+ фильтры) |
| GET    | `/payments/:id`               | bearer   | Платёж: свой или любой для support/admin |

### Пример сценария (curl)

```bash
# регистрация покупателя
curl -X POST localhost:3000/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"secret123"}'
TOKEN=...  # из ответа

# администратор создаёт товар (email админа должен быть в ADMIN_EMAILS)
curl -X POST localhost:3000/products -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Кофемолка","description":"100 г","priceMinor":299000,"currency":"RUB","stock":5}'

# корзина -> заказ
curl -X POST localhost:3000/cart/items -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"productId":"<uuid>","quantity":2}'
curl -X POST localhost:3000/orders -H "Authorization: Bearer $TOKEN"
ORDER_ID=...

# оплата картой (один шаг, платёж сразу succeeded)
curl -X POST localhost:3000/orders/$ORDER_ID/payment -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"method":"card","card":{"number":"4242 4242 4242 4242","expMonth":12,"expYear":2030,"cvv":"123"}}'

# оплата через PayPal (два шага, как у настоящего PayPal API)
curl -X POST localhost:3000/orders/$ORDER_ID/payment -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"method":"paypal"}'
# → {"payment":{"id":"...","method":"paypal","status":"pending",...},
#    "approvalUrl":"https://paypal.stubs.example/approve/PP-..."}
# покупатель «одобряет» платёж по approvalUrl (в заглушке этот шаг пропускается)
curl -X POST localhost:3000/payments/paypal/<paymentId>/capture -H "Authorization: Bearer $TOKEN"
```

### Заглушки платёжных провайдеров

Оба провайдера детерминированы, сеть не используется. Raw-данные карты не сохраняются —
в БД пишутся только `gateway_transaction_id` / `gateway_reference` и последние 4 цифры.

Карта (порт `CardGateway`, адаптер `FakeCardGateway`):

| Номер | Результат |
|-------|-----------|
| `4242 4242 4242 4242` | успех (Luhn-валидная) |
| `4000 0000 0000 0002` | отказ (`409 Payment declined`) |
| любое с ошибкой Luhn / просроченное / с плохим CVV | `400 InvalidCardError` |

PayPal (порт `PaypalGateway`, адаптер `FakePaypalGateway`) — approval flow, как у настоящего PayPal API:

1. `createApproval` создаёт сессию одобрения и возвращает `approvalId` + фейковый `approvalUrl`;
2. покупатель одобряет платёж по этому URL (в заглушке шаг пропускается);
3. `capturePayment(approvalId)` захватывает средства; `approvalId` **одноразовый** —
   повторный capture или неизвестный id → `409 Payment declined: approval_not_found_or_already_captured`.

Состояние approval-сессий живёт в памяти заглушки (как «состояние на стороне PayPal»)
и сбрасывается при рестарте сервиса.

## Архитектура

Гексагональная архитектура (ports & adapters) + ограниченные контексты.

```
                       ┌──────────────────────────────────┐
                       │          Composition root         │
                       │        src/composition/*          │
                       │  (binds ports to adapters here)   │
                       └────────────────┬─────────────────┘
            Express ──► presentation ──► application (use cases) ──► domain
                                          │ ports (interfaces)
             ┌────────────────────────────┼────────────────────────────┐
       PostgreSQL adapters          In-memory event bus          Card/PayPal stubs
       (repositories, schema)       (shared/infrastructure)      (payments)
```

Правила зависимостей (соблюдаются структурно):

- **domain** не зависит ни от чего, кроме shared kernel (`src/shared/domain`): ни Express, ни `pg`, ни внешних библиотек;
- **application** (use cases) зависит только от своего домена и интерфейсов-портов; репозитории и внешние сервисы — это интерфейсы;
- **infrastructure** — реализации портов: PostgreSQL-репозитории, scrypt-хеширование, HS256 JWT, шина событий, шлюз-заглушка;
- **presentation** — HTTP-адаптеры: контроллеры только парсят ввод, вызывают use case и формируют ответ; **к БД контроллеры не обращаются**;
- **composition root** (`src/composition`) — единственное место, где порты связываются с реализациями.

```
src/
├── main.ts                          # запуск: контейнер -> express -> http
├── composition/
│   ├── container.ts                 # сборка всех контекстов
│   └── adapters/                    # межконтекстные glue-адаптеры
├── shared/
│   ├── domain/                      # errors, money (копейки), actor, events, id-generator
│   ├── application/ports/           # PasswordHasher, TokenService
│   ├── infrastructure/              # config, pg pool+schema, scrypt, jwt, event bus, uuid
│   └── presentation/http/           # auth-middleware, error-handler, validate, app
└── contexts/
    ├── users/          (domain | application | infrastructure | presentation/http)
    ├── catalog/        (…)
    ├── orders/         (… + cart внутри этого контекста)
    ├── payments/       (… + refunds)
    └── notifications/  (application | infrastructure — реагирует только на события, без HTTP)
```

### Ограниченные контексты и их интеграция

Контексты **не импортируют внутренности друг друга**. Точки интеграции:

| Направление | Механизм | Где определён контракт |
|-------------|----------|------------------------|
| orders → catalog | Порт `CatalogGateway` (snapshot товаров, атомарные reserve/release остатков). Адаптер `CatalogGatewayAdapter` в composition root оборачивает публичный `CatalogApi` каталога и переводит его ошибки в ошибки контекста orders | `orders/application/ports/catalog-gateway.ts`, `catalog/application/catalog-api.ts` |
| payments → orders | Порт `OrderGateway` (проекция заказа для оплаты). Адаптер `OrderGatewayAdapter` |
| orders → payments | Порт `RefundGateway` (возврат денег при отмене оплаченного заказа). Адаптер `RefundGatewayAdapter` → публичный `RefundApi` payments |
| orders → notifications | Событие `orders.order-canceled` через `DomainEventBus`; `OnOrderCanceled` отправляет уведомление покупателю | `payments/application/ports/order-gateway.ts` |
| payments → orders | **Событие** `payments.payment-succeeded` через `DomainEventBus`; orders подписывается обработчиком `OnPaymentSucceeded` и переводит заказ в `paid` | `payments/application/events/payment-succeeded.ts` |
| users → shared | Порты `PasswordHasher` и `TokenService` (scrypt и JWT — заменимые адаптеры) | `shared/application/ports/*` |

Каждый контекст имеет собственный **schema в PostgreSQL** (`users`, `catalog`, `orders`, `payments`);
внешних ключей между схемами нет — целостность на стыках обеспечивают use cases.

### Модель остатков (важно)

1. Корзина хранит только `productId` + `quantity` — цены берутся из каталога в момент просмотра и оформления.
2. При оформлении заказа (`PlaceOrder`) остатки **списываются атомарно** (условный `UPDATE ... WHERE stock >= qty` в одной транзакции, all-or-nothing).
3. Если после списания вставка заказа не удалась — **компенсация**: остатки возвращаются (`releaseStock`).
4. Отмена неоплаченного заказа возвращает остатки на склад. Оплаченный заказ отменить нельзя (`409`).
5. Оплата не трогает склад: остатки уже зарезервированы заказом.

### Мультивалютность

- Валюта — атрибут товара (`RUB`, `USD`, `EUR`); цена хранится в минорных единицах:
  копейки для RUB, центы для USD/EUR (у всех трёх валют два знака после запятой).
- Корзина может содержать товары в разных валютах — в ответе `GET /cart` поля
  `currency` и `totalMinor` будут `null` (итог в смешанной валюте не имеет смысла),
  но **оформить такой заказ нельзя**: `PlaceOrder` проверяет единственность валюты
  по снимкам каталога и отклоняет заказ с `409 MixedCurrenciesError`.
- Заказ фиксирует свою валюту (`Order.currency`); все позиции и итог — в ней.
- Платёж (`Payment.currency`) и refund (`Refund.currency`) создаются в валюте заказа
  и передаются провайдеру вместе с суммой. Конверсия валют и курсы не поддерживаются.

### Минимальная сумма оплаты

Заказ нельзя оплатить, если его сумма (после скидки) меньше минимума для валюты заказа:
**100 RUB / 2 USD / 2 EUR** (минорные единицы — константы в
`payments/domain/payment-limits.ts`).

Правило живёт в домене платежей и применяется к **сумме заказа** в обоих платёжных
use cases — карта и PayPal — до обращения к провайдеру (`409 PaymentBelowMinimumError`).
Отдельные части оплаты могут быть меньше минимума — важна сумма заказа. Заказ, который
нельзя оплатить, всё же можно оформить и отменить (остатки вернутся на склад) — по
требованию проверяется именно оплата, а не оформление.

### Скидки (расчёт стоимости заказа)

Сумма заказа = сумма позиций − скидка. Итог (`totalMinor`) — сумма **после скидки**:
именно её получают платёж, refund и правило минимальной суммы оплаты. Чистая функция
ценообразования живёт в домене заказов (`orders/domain/discount.ts`) и применяется
агрегатом `Order.place`.

- объёмная скидка **10%**, если сумма позиций (до скидки) **больше** порога в валюте
  заказа: 5000 RUB, 100 USD или 100 EUR (эквиваленты в той же пропорции, что и у
  правила минимальной суммы);
- промокод **`SALE20`** (20%) покупатель вводит при оформлении: `{promoCode: "SALE20"}`
  в `POST /orders`; неизвестный промокод → `400` (явная ошибка, чтобы покупатель не
  думал, что скидка применена);
- скидки **не складываются** — применяется большая из них;
- скидка **не может превышать 50%** суммы (ограничение в домене);
- скидка хранится на заказе (`discountMinor`, `promoCode`) и видна в ответе API.

### Жизненный цикл заказа и возвраты

```
pending_payment ──оплата (card / paypal)──► paid ──админ: /deliver──► delivered
      │                                        │
      └───────────── отмена (с причиной) ──────┴─────────────► canceled

   отмена возможна только пока НЕ начата сборка (POST /orders/:id/packing)
```

- **причина отмены обязательна** и передаётся тем, кто отменяет (`{reason}` в запросе):
  она сохраняется в заказе (`cancellationReason`), в записи refund
  (`payments.refunds.reason`) и включается в уведомление покупателю;
- `pending_payment` → `canceled`: остатки возвращаются на склад;
- `paid` → `canceled`: сначала возвращаются **все успешные платежи** — каждый через того
  провайдера, которым он был сделан (порт `RefundGateway` → публичный `RefundApi`
  контекста payments; card → refund по transaction_id, paypal → refund по
  capture-транзакции), с причиной отмены. Причина валидируется **до** refund; если
  хотя бы один refund невозможен или отклонён — **отмена прерывается**, заказ остаётся
  оплаченным (уже возвращённые части при повторной отмене пропускаются); после
  успешного refund всех платежей заказ отменяется и остатки возвращаются на склад;
- **сборка**: admin/manager выставляет признак «сборка начата» (`POST /orders/:id/packing`);
  после этого заказ нельзя отменить — ни оплаченный, ни неоплаченный (`409`).
  Оплатить неоплаченный заказ после начала сборки можно, доставка — по-прежнему
  только для оплаченных;
- `delivered` и `canceled` — терминальные статусы, отмена запрещена (`409`);
- один refund на платёж: проверка в `RefundService` + unique-ограничение `payments.refunds.payment_id`
  в БД как защита от гонок; повторные попытки в демо-режиме не поддержаны.

### Уведомления (контекст notifications)

После успешной отмены orders публикует событие `orders.order-canceled`
(`{orderId, userId, currency, totalMinor, refundMinor}`). Контекст notifications подписан на него
и «отправляет» покупателю письмо через порт `NotificationSender` — заглушка пишет в консоль
(текст отличается для отмен с возвратом денег и без и всегда включает причину отмены). Контекст не имеет своего HTTP-слоя:
он реагирует только на события.

### Частичные платежи

Заказ можно оплачивать частями и разными способами (например: карта 5000 RUB, затем
PayPal — остаток): `POST /orders/:orderId/payment` принимает `amountMinor` (по умолчанию —
весь остаток). Заказ считается оплаченным, когда сумма успешных платежей **≥ суммы заказа**
(после скидки): в этот момент payments публикует `payments.payment-succeeded`, и orders
переводит заказ в `paid`. Части, не покрывающие заказ, заказ оплаченным не делают.

**Переплата запрещена**: платёж не может превышать остаток (`total − сумма успешных
платежей`), иначе `409 OverpaymentError`. Подтверждение платежей сериализуется
per-order блокировкой (PostgreSQL advisory lock): гонка «два платежа одновременно»
не приводит к переплате — проигравшая попытка помечается `failed`, а её карточный
charge автоматически возвращается провайдером.

### Согласованность оплаты

Платёж (статусы `pending → succeeded | failed`) сохраняется, затем — когда он делает
сумму успешных платежей равной сумме заказа — публикуется `payments.payment-succeeded`;
заказ помечается оплаченным подписчиком. PayPal остаётся в `pending`, пока покупатель
не одобрит платёж и средства не будут захвачены (`CapturePaypalPayment`); capture
дополнительно проверяет, что заказ всё ещё ждёт оплаты и что платёж не превышает остаток.
Обработчик события идемпотентен (перевод возможен только из статуса `pending_payment`).
В in-memory шине сбой обработчика логируется — в продакшене это место заменяется брокером +
outbox без изменений в домене и use cases.

### Безопасность и данные

- пароли: scrypt (node:crypto), формат `scrypt:<salt>:<hash>`, сравнение `timingSafeEqual`;
- токены: HS256 JWT, TTL 24 часа, stateless-проверка в middleware;
- валидация ввода: контроллеры через `shared/presentation/http/validate` + повторные инварианты в домене;
- все SQL — параметризованные; UUID-параметры дополнительно валидируются по формату.

## Как расширять

- **Реальные платёжные провайдеры**: классы, реализующие порты `CardGateway` и `PaypalGateway` (`application/ports/payment-gateway.ts`), подмена в `composition/container.ts`. Домен и use cases не меняются.
- **Брокер сообщений вместо in-memory шины**: реализовать `DomainEventBus` (RabbitMQ/Kafka) — контракты уже есть.
- **Другая БД**: реализовать интерфейсы `*Repository` — домену всё равно.
- **Мягкое удаление/админ-управление каталогом**: добавить use cases в контекст catalog, домен уже поддерживает `increaseStock`/`decreaseStock`.

## Осознанные упрощения (для учебного проекта)

- событийная шина in-memory, без persistence/outbox;
- состояние approval-сессий и captures PayPal-заглушки живёт в памяти процесса (сбрасывается при рестарте);
- нет конверсии валют: товары в разных валютах нельзя объединить в один заказ, курсы не хранятся;
- скидка округляется до минорной единицы (`Math.round`); промокоды заданы константой в домене (нет CRUD);
- частичные платежи сериализуются advisory-локом PostgreSQL (в рамках одной БД);
- `manager` не видит платежи, а `support` — заказы (строго по требованиям); refund-записи не выставляются через API;
- refund: одна попытка на платёж, ретраи и частичные возвраты не поддержаны;
- уведомления только пишутся в консоль (нет хранения и эндпоинта просмотра);
- резерв остатков живёт до оплаты/отмены (нет тайм-аута резервов);
- нет тестов, миграций-фреймворка и rate limiting;
- регистрация единственных админов — через `ADMIN_EMAILS`.
