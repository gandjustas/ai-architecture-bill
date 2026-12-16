# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL, гексагональная архитектура (ports and adapters).
Все денежные суммы хранятся и передаются в **минимальных единицах валюты** (копейки, центы —
целые числа) вместе с кодом валюты: `{ "amountMinor": 199900, "currency": "RUB" }`.
Поддерживаются RUB, USD, EUR (см. раздел «Многовалютность»).

## Запуск

```bash
npm install
cp .env.example .env        # задать DATABASE_URL, AUTH_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD
npm run build
npm run migrate             # применяет migrations/*.sql
npm start
npm test                    # тесты use cases на in-memory адаптерах, без БД
```

Если заданы `ADMIN_EMAIL` и `ADMIN_PASSWORD`, при старте создаётся администратор.

## Архитектура

```
src/
  shared/                 общее ядро
    domain/               Money, Actor/Role, доменные ошибки
    application/          технические порты: IdGenerator, Clock, TransactionRunner, EventBus
    infrastructure/       PostgreSQL (Database, транзакции), in-process шина событий, HTTP-утилиты
  users/ | catalog/ | orders/ | payments/ | notifications/   ограниченные контексты
    domain/               сущности и правила; без Express, pg и прочих библиотек
    application/          use cases и порты (интерфейсы репозиториев и шлюзов)
    contracts/            ПУБЛИЧНЫЙ контракт контекста: API для других контекстов и события
    infrastructure/       адаптеры: Pg*Repository, шлюзы, http/*Router
  compositionRoot.ts      связывание портов с адаптерами и контекстов между собой
  main.ts                 точка входа
```

Правила зависимостей:

- `domain` зависит только от `shared/domain`.
- `application` зависит от своего `domain`, своих портов, `shared/application` и
  собственного `contracts` (реализует его).
- Контекст обращается к другому контексту **только** через его `contracts`, и только из
  своего слоя `infrastructure` (адаптер-переводчик, anti-corruption layer). Use cases
  работают с собственными портами (`CatalogGateway`, `OrdersGateway`).
- Репозитории — интерфейсы в `application/ports.ts`, реализации — `infrastructure/Pg*Repository.ts`.
- HTTP-контроллеры (`infrastructure/http/*Router.ts`) только разбирают запрос и вызывают
  use case; к БД они не обращаются.
- В БД у каждого контекста своя схема (`users`, `catalog`, `orders`, `payments`), внешних
  ключей между схемами нет.

### Взаимодействие контекстов

| Откуда → куда       | Способ                                                                 |
|---------------------|------------------------------------------------------------------------|
| HTTP → users        | `AuthApi.authenticate` (через middleware, собранный в composition root)|
| orders → catalog    | порт `CatalogGateway` → адаптер → контракт `CatalogApi` (`reserveStock`, `releaseStock`, `getProducts`) |
| payments → orders   | порт `OrdersGateway` → адаптер → контракт `OrdersPaymentApi`           |
| payments ⇒ orders   | событие `payments.PaymentSucceeded` → `RecordOrderPayment`                  |
| orders ⇒ payments   | событие `orders.OrderCancelled` (с `refund`) → `RefundPayment`         |
| orders, payments ⇒ notifications | `orders.OrderCancelled`, `payments.PaymentRefunded` → письма покупателю |
| notifications → users | порт `RecipientDirectory` → адаптер → контракт `UserDirectoryApi`    |
| orders ⇒ *          | события `orders.OrderPlaced`, `orders.OrderCancelled`, `orders.OrderPaid`, `orders.OrderDelivered` |

### Согласованность

- Оформление заказа — одна транзакция: блокировка корзины → списание остатков (строки
  товаров блокируются в порядке id) → создание заказа → очистка корзины.
- Отмена — одна транзакция: блокировка заказа → проверка статуса `PENDING_PAYMENT` →
  возврат остатков.
- Оплата блокирует заказ (`SELECT … FOR UPDATE`), поэтому параллельные оплата и отмена
  невозможны; уникальный индекс не даёт оплатить заказ дважды. Отклонённые платежи
  сохраняются в истории. Порядок блокировок везде одинаков: заказ, затем платёж.
- Транзакция передаётся репозиториям неявно через `AsyncLocalStorage`, поэтому use case
  не знает о PostgreSQL — он видит только порт `TransactionRunner`.
- Шина событий синхронная и выполняется в транзакции публикующего use case. Для выноса
  контекстов в отдельные сервисы её нужно заменить на transactional outbox + брокер.
  Ограничение заглушки: списание по карте происходит внутри транзакции; с реальным
  шлюзом нужен двухфазный платёж (авторизация → подтверждение) или компенсация.

## HTTP API

Аутентификация: `Authorization: Bearer <token>` (токен из `/auth/login`).

| Метод и путь                    | Кто          | Описание |
|---------------------------------|--------------|----------|
| `POST /auth/register`           | все          | `{email, password}` — регистрация покупателя |
| `POST /auth/login`              | все          | `{email, password}` → `{token, user}` |
| `GET /auth/me`                  | вошедший     | текущий пользователь |
| `POST /users`                   | admin        | `{email, password, role}` — создать пользователя с ролью `customer`/`manager`/`support`/`admin` |
| `GET /products`, `GET /products/:id` | все     | каталог |
| `POST /products`                | admin        | `{name, description?, price: {amountMinor, currency}, stock}` |
| `PATCH /products/:id`           | admin        | любые из `{name, description, price, stock}` |
| `GET /cart`                     | вошедший     | корзина с ценами и суммой |
| `POST /cart/items`              | вошедший     | `{productId, quantity?}` — добавить |
| `PUT /cart/items/:productId`    | вошедший     | `{quantity}` — изменить количество |
| `DELETE /cart/items/:productId` | вошедший     | убрать позицию |
| `DELETE /cart`                  | вошедший     | очистить корзину |
| `POST /orders`                  | вошедший     | `{promoCode?}` — оформить заказ из корзины (списывает остатки, считает скидку) |
| `GET /orders`                   | вошедший     | покупатель и поддержка — свои заказы, manager/admin — все |
| `GET /orders/:id`               | владелец/manager/admin | заказ |
| `POST /orders/:id/cancel`       | владелец/admin | `{reason}` — отменить заказ, пока не началась сборка: остатки на склад, для оплаченного — возврат денег |
| `POST /orders/:id/assembly`     | manager/admin | отметить «сборка начата» (после этого заказ не отменить) |
| `POST /orders/:id/deliver`      | admin        | отметить доставленным оплаченный заказ, сборка которого начата |
| `GET /orders/:id/refunds`       | владелец/support/admin | возвраты по заказу |
| `POST /orders/:id/payment`      | владелец     | оплатить весь остаток или часть (`amount?`); способ — полем `method` (см. ниже) |
| `POST /payments/:id/paypal/capture` | владелец | завершить PayPal-платёж после подтверждения покупателем |
| `GET /orders/:id/payments`      | владелец/support/admin | история попыток оплаты |

Ошибки: `{ "error": { "code", "message" } }`; 400 — валидация, 401, 403, 404,
409 — конфликт состояния (нет остатка, заказ уже оплачен/отменён), 422 — платёж отклонён
или сумма заказа ниже минимальной (`PAYMENT_BELOW_MINIMUM`).

### Скидки

Сумма заказа = «цена × количество» по позициям (`subtotal`) − скидка (`discount`) = `total`.
Правила — в `src/orders/domain/discountPolicy.ts`:

- сумма **больше** 5000 ₽ → скидка 10% (для USD/EUR порог — 100 $ / 100 €, курсов в домене нет);
- промокод `SALE20` (покупатель вводит в `POST /orders`, регистр не важен) → 20%;
  неизвестный промокод — `400 PROMO_CODE_INVALID`, заказ не оформляется;
- скидки не складываются — применяется большая;
- скидка не больше 50% суммы; копейки округляются в пользу покупателя, но в пределах потолка.

Скидка считается один раз при оформлении и хранится в заказе (миграция `007_order_discounts.sql`):
смена правил не меняет уже оформленные заказы. `Order.total` — сумма **после** скидки, и только
она уходит наружу: в `PayableOrder.amount` для payments (оплата картой/PayPal и правило
минимальной суммы) и в `refund.amount` события `OrderCancelled` (возврат). Payments о скидках
ничего не знает.

### Минимальная сумма оплаты

Заказ нельзя оплатить, если его сумма (после скидки) меньше **100 ₽, 2 $ или 2 €** — порог задан для каждой
валюты отдельно, без пересчёта по курсу. Правило живёт в домене платежей
(`src/payments/domain/minimumPaymentPolicy.ts`) и проверяется в общем шаге `lockPayableOrder`
до обращения к провайдеру — одинаково для карты и PayPal. Оформить такой заказ можно,
но оплатить нельзя — его остаётся только отменить (остатки вернутся на склад).

## Роли и права

Права описаны в одном месте — `src/shared/domain/actor.ts` (`ROLE_PERMISSIONS`, `can`, `assertCan`).
Use cases проверяют права сами, HTTP-слой (`requirePermission`) лишь дублирует проверку на входе.

| Право                   | customer | manager | support | admin |
|-------------------------|:--------:|:-------:|:-------:|:-----:|
| свои заказы: смотреть, оплачивать, отменять до сборки (с возвратом) | ✓ | ✓ | ✓ | ✓ |
| `orders.view_any` — видеть все заказы     |   | ✓ |   | ✓ |
| `orders.cancel_any` — отменять любые заказы (до сборки) |   |   |   | ✓ |
| `orders.start_assembly` — отмечать начало сборки |   | ✓ |   | ✓ |
| `orders.mark_delivered` — отмечать доставку |   |   |   | ✓ |
| `payments.view_any` — платежи и возвраты по любому заказу |   |   | ✓ | ✓ |
| `payments.refund` — возврат по чужому платежу |   |   |   | ✓ |
| `catalog.manage`, `users.manage`          |   |   |   | ✓ |

Чужой заказ, который роли не виден, отдаётся как 404; видимый, но недоступный для действия — 403
(например, менеджер отменяет чужой заказ). Возврат проверяет права ещё раз в контексте payments:
событие `OrderCancelled` несёт `cancelledBy`, и `RefundPayment` разрешает возврат только плательщику
или роли с `payments.refund` — иначе отмена откатывается целиком. Миграция `005_roles.sql`
расширяет CHECK-ограничение на `users.users.role`.

## Жизненный цикл заказа, отмена и возврат денег

```
PENDING_PAYMENT ──оплата──▶ PAID ──доставка (admin, после начала сборки)──▶ DELIVERED
       │                      │
       └──отмена──▶ CANCELLED ◀──отмена + возврат денег
          (только пока сборка не началась)

Сборка — признак assemblyStartedAt, а не статус: её отмечает manager/admin
(POST /orders/:id/assembly) у неоплаченного или оплаченного заказа, один раз.
```

- После начала сборки заказ отменить нельзя — ни оплаченный, ни неоплаченный
  (`409 ORDER_ASSEMBLY_STARTED`); неоплаченный при этом по-прежнему можно оплатить.
  Это правило агрегата `Order.cancel()`; `OrderView.cancellable` подсказывает клиенту,
  доступна ли отмена.
- Доставленный заказ отменить нельзя (`409 ORDER_ALREADY_DELIVERED`); доставить можно
  только оплаченный заказ, сборка которого начата (`409 ORDER_NOT_ASSEMBLED`).
- **Причина отмены обязательна** (`{ "reason": "..." }`, 1–500 символов после обрезки пробелов,
  иначе `400 CANCELLATION_REASON_REQUIRED/_TOO_LONG`). Её передаёт тот, кто отменяет —
  покупатель или администратор. Причина сохраняется в заказе (`cancellationReason`), едет в
  событии `orders.OrderCancelled.reason`, становится причиной возврата (`Refund.reason`,
  передаётся провайдеру), попадает в `payments.PaymentRefunded.reason` и в оба письма
  покупателю — об отмене и о возврате.
- Миграция `006_assembly_and_cancellation_reason.sql` добавляет `assembly_started_at` и
  `cancellation_reason` (старым отменённым заказам — «Причина не указана»).
- Отмена всегда возвращает остатки на склад.
- `Order.cancel()` возвращает **все** засчитанные успешные платежи (заказ мог быть оплачен
  полностью или частично, несколькими платежами), и событие `orders.OrderCancelled` несёт
  `refunds: [{paymentId, amount}]` (в валюте заказа). Контекст payments
  (подписчик `payments/infrastructure/orderEventsSubscriber.ts`) выполняет `RefundPayment`
  для каждого: выбирает провайдера по `payment.method` — карточный шлюз или PayPal
  (`POST /v2/payments/captures/{id}/refund` в модели API PayPal), — создаёт запись `Refund`,
  переводит платёж в `REFUNDED` и публикует `payments.PaymentRefunded` (одно письмо на возврат).
- Всё это происходит в одной транзакции с отменой: если провайдер отказал в возврате любого
  из платежей, отмена и уже выполненные в ней возвраты откатываются, клиент получает
  `422 REFUND_FAILED`.
  При переходе на асинхронную шину это станет сагой со статусом «ожидает возврата».

### Уведомления (контекст `notifications`)

- Подписан на `orders.OrderCancelled` и `payments.PaymentRefunded`; адрес покупателя
  получает через контракт `users/contracts` → `UserDirectoryApi`.
- Порт `NotificationSender`, реализация-заглушка `ConsoleNotificationSender` пишет письмо
  в лог.
- Письма ставятся в очередь через `TransactionRunner.afterCommit` и уходят только после
  фиксации транзакции: если отмена откатилась, покупатель ничего не получит. Сбой отправки
  не откатывает уже зафиксированную отмену.

## Способы оплаты

Покупатель выбирает способ в `POST /orders/:id/payment`:

```jsonc
// Карта: синхронное списание, ответ — завершённый платёж (SUCCEEDED) или 422
{ "method": "card", "card": { "number": "4242 4242 4242 4242", "expMonth": 12, "expYear": 2030, "cvc": "123", "holder": "IVAN" } }

// PayPal: ответ — платёж PENDING с approvalUrl, куда нужно отправить покупателя
{ "method": "paypal", "returnUrl": "https://shop.example/return", "cancelUrl": "https://shop.example/cancel" }
```

### Оплата частями

Заказ можно оплачивать несколькими платежами, в том числе разными способами. В любом из
запросов выше можно передать `"amount": { "amountMinor": 100000, "currency": "RUB" }` — сумму
этой части; без `amount` списывается весь остаток.

- Заказ становится `PAID`, когда сумма успешных платежей достигает суммы заказа (после скидки);
  до этого он остаётся `PENDING_PAYMENT`, а `OrderView` показывает `payments`, `paidAmount`
  и `outstanding`.
- **Переплата запрещена.** Payments получает от orders остаток (`PayableOrder.outstanding`) под
  блокировкой заказа и отклоняет часть больше остатка **до** обращения к провайдеру
  (`409 ORDER_OVERPAYMENT`, `src/payments/domain/paymentAmountPolicy.ts`). Последний рубеж —
  агрегат `Order.recordPayment()`, который засчитывает платёж (идемпотентно по `paymentId`).
- Часть должна быть в валюте заказа и больше нуля (`400 PAYMENT_CURRENCY_MISMATCH`,
  `INVALID_PAYMENT_AMOUNT`). Правило минимальной суммы относится к сумме заказа, а не к части.
- Каждый `payments.PaymentSucceeded` обрабатывает `RecordOrderPayment` в orders; `orders.OrderPaid`
  публикуется один раз — когда заказ оплачен полностью.
- Миграция `008_partial_payments.sql`: снимает индекс «один успешный платёж на заказ», заводит
  `orders.order_payments` и переносит туда прежний `orders.payment_id`.

PayPal работает в два шага: (1) создание платежа в PayPal и редирект покупателя по
`approvalUrl`; (2) после возврата покупателя — `POST /payments/:id/paypal/capture`, который
списывает деньги (и засчитывает их в заказ). Если заказ успели отменить или полностью
оплатить, либо, пока покупатель подтверждал, часть оплатили другим платежом и этот стал
больше остатка, — на шаге 2 платёж переходит в `CANCELLED` без списания. Повторный
capture успешного платежа идемпотентен. `returnUrl`/`cancelUrl` необязательны —
по умолчанию строятся из `PUBLIC_BASE_URL`.

Как это устроено в архитектуре:

- Домен `Payment` один для всех способов: `method` (`CARD`/`PAYPAL`) и общий жизненный
  цикл `PENDING → SUCCEEDED | DECLINED | CANCELLED`.
- У каждого провайдера свой порт, потому что их модели взаимодействия различаются:
  `CardPaymentGateway.charge` (один вызов) и `PayPalGateway.createCheckout` + `capture`.
- `payments/infrastructure/paypal/payPalApi.ts` описывает «чужой» API PayPal (суммы
  строками `"3998.00"`, `intent`, `purchase_units`, `links[rel=approve]`, ошибки
  `details[].issue`) и его заглушку `FakePayPalApi`; `PayPalGatewayAdapter` переводит этот
  API в наш порт. Подключение настоящего PayPal — новый `PayPalApiClient`, без правок в
  домене и use cases.
- Контекст orders не изменился: он по-прежнему реагирует на `payments.PaymentSucceeded`
  (в событие добавлено поле `method`).

Заглушка PayPal подтверждает оплату автоматически; списание на сумму больше
100 000.00 в валюте заказа отклоняется (`INSTRUMENT_DECLINED`) — так можно проверить отказ.

## Многовалютность

- `Money` в общем ядре — это пара «сумма в минимальных единицах + валюта» (`RUB`, `USD`,
  `EUR`). Сложение и сравнение сумм в разных валютах запрещено (`CURRENCY_MISMATCH`);
  конвертации валют в системе нет.
- **Каталог.** У цены товара есть валюта; администратор задаёт её при создании и может
  сменить через `PATCH /products/:id`.
- **Корзина.** Товар в другой валюте добавить нельзя (`409 MIXED_CURRENCIES`). Если валюта
  товара сменилась уже после добавления, `GET /cart` вернёт `mixedCurrencies: true` и
  `total: null`, а оформить заказ не получится.
- **Заказ.** Инвариант агрегата `Order`: все позиции — в одной валюте, она становится
  валютой заказа (`order.currency`); итог считается в ней. Это правило проверяется в домене
  (`orders/domain/currencyPolicy.ts`) независимо от проверки корзины.
- **Оплата и возврат.** `OrdersPaymentApi` отдаёт сумму к оплате вместе с валютой заказа;
  платёж хранит её, карточный шлюз и PayPal получают сумму в этой валюте (для PayPal —
  `currency_code` = код валюты заказа). Возврат идёт на ту же сумму в той же валюте:
  `RefundPayment` сверяет сумму и валюту из события с платежом (`REFUND_AMOUNT_MISMATCH`).
- **Уведомления** форматируют сумму со знаком валюты: `3 998,00 ₽`, `49,99 $`, `10,00 €`.
- Миграция `004_multicurrency.sql` переименовывает колонки `*_kopecks` → `*_minor`,
  добавляет `currency` и проставляет `RUB` существующим данным.

### Тестовые карты (заглушка шлюза)

| Номер                 | Результат |
|-----------------------|-----------|
| `4242 4242 4242 4242` | успех |
| `4000 0000 0000 0002` | отказ: недостаточно средств |
| `4000 0000 0000 0069` | отказ: карта заблокирована |

Номер карты нигде не сохраняется — в БД пишутся только последние 4 цифры.
