# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Гексагональная архитектура (ports and adapters),
пять ограниченных контекстов: **users**, **catalog**, **orders**, **payments**, **notifications**.
Многовалютность: цены, заказы и платежи в **RUB, USD или EUR**. Все суммы хранятся и передаются
целым числом минимальных единиц валюты (`*Minor`: копейки, центы; `BIGINT` в БД) рядом с полем `currency`.

## Запуск

```bash
npm install
cp .env.example .env          # заполнить DATABASE_URL, AUTH_TOKEN_SECRET, ADMIN_*
npm run migrate               # создаёт схемы users, catalog, orders, payments
npm run dev                   # или: npm run build && npm start
npm test                      # юнит-тесты домена и use cases (без БД и HTTP)
npm run arch:check            # автоматическая проверка архитектурных правил
```

## Структура

```
src/
  shared/                     общее ядро (без зависимостей)
    domain/                   Currency, Money (сумма + валюта), базовые ошибки, Guard, Page
    application/              порты: TransactionManager, EventPublisher/Subscriber, Clock, IdGenerator; Principal и права ролей
  platform/                   технические адаптеры общего назначения
    db/                       PgDatabase (пул + транзакции через AsyncLocalStorage), миграции
    events/                   InMemoryEventBus
    http/                     createApp, аутентификация, валидация формы запроса, маппинг ошибок
  <context>/                  users | catalog | orders | payments | notifications
    domain/                   сущности, value objects, доменные ошибки, интерфейсы репозиториев
    application/              use cases и порты, нужные use cases
    api/                      опубликованный интерфейс для других контекстов (users, catalog, orders)
    contracts/                опубликованные интеграционные события (orders, payments)
    infrastructure/           адаптеры: Pg*Repository, шлюзы к другим контекстам, крипто, платёжная заглушка
    interface/http/           Express-роутеры (контроллеры)
    module.ts                 сборка контекста (связывание портов с адаптерами)
  main.ts                     composition root
migrations/001_init.sql       по схеме БД на контекст, без внешних ключей между схемами
migrations/002_paypal_payments.sql   способ оплаты, реквизиты PayPal, статус pending
migrations/003_delivery_and_refunds.sql   статус delivered, возвраты
migrations/004_multicurrency.sql   *_kopecks -> *_minor, столбцы currency (старые данные — RUB)
migrations/005_staff_roles.sql   роли manager и support
migrations/006_assembly_and_cancellation_reason.sql   признак «сборка начата», причина отмены и возврата
migrations/007_order_discounts.sql   сумма до скидки, скидка, промокод (старые заказы — без скидки)
migrations/008_partial_payments.sql   оплата частями: orders.order_payments, снят «один успешный платёж на заказ»
migrations/009_regions.sql   регион пользователя, адрес и регион доставки заказа, регион заказа в платеже
tests/                        тесты на фейковых адаптерах портов
```

## Как выполнены требования к архитектуре

| Требование | Реализация |
|---|---|
| Ports and adapters | Порты — интерфейсы в `domain/` и `application/`; адаптеры — `infrastructure/`, `interface/http/`, `platform/`. Связывание только в `module.ts` и `main.ts`. |
| Домен не зависит от Express/PostgreSQL/библиотек | `domain/` импортирует только свой домен и `shared/domain`. Даже встроенные модули Node.js там не используются. |
| Контексты разделены | Отдельные папки и схемы БД; общий код только в `shared` (Money, ошибки, порты). |
| Общение только через интерфейсы/события | orders → catalog: порт `CatalogGateway` → адаптер → `catalog/api/CatalogApi`. payments → orders: порт `OrderGateway` → адаптер → `orders/api/OrdersApi`. payments → orders: событие `payments.PaymentSucceeded` → `MarkOrderPaid` (засчитывает платёж, в том числе частичный). orders → payments и notifications: событие `orders.OrderCancelled` → `RefundOrderPayment` и `NotifyOrderCancelled`. notifications → users: порт `RecipientDirectory` → `users/api/UsersApi`. |
| Репозиторий — интерфейс | `UserRepository`, `ProductRepository`, `CartRepository`, `OrderRepository`, `PaymentRepository` в `domain/`; реализации `Pg*Repository` в `infrastructure/`. |
| Use cases отдельно от контроллеров | Классы в `application/`; роутеры только разбирают запрос, вызывают use case и сериализуют ответ. |
| Контроллеры не ходят в БД | Роутеры получают только use cases; правило `controllers-do-not-touch-db` в `.dependency-cruiser.cjs`. |

Правила зависимостей проверяются `npm run arch:check` (dependency-cruiser): чистота домена и
use cases, изоляция контекстов, запрет доступа к БД из контроллеров, отсутствие циклов.

## Роли и права

| Роль | Что может сверх своих корзины, заказов и платежей |
|---|---|
| `customer` — покупатель | ничего: видит только свои заказы и платежи (в любом регионе) |
| `manager` — менеджер | видеть и **отменять заказы своего региона** (`orders.view_any`, `orders.cancel_any`); собирать и доставлять не может |
| `support` — поддержка | видеть **платежи по заказам своего региона** (`payments.view_any`); заказы покупателей не видит и не отменяет, поэтому **возврат сделать не может** |
| `admin` — администратор | заказы своего региона (просмотр, отмена, начало сборки `orders.assemble`, доставка), платежи своего региона, каталог, назначение ролей и регионов |

- Роли хранит контекст users (`shared/domain/Role.ts` — общий список ролей). Матрица «роль → права» описана
  в одном месте, `shared/application/Principal.ts`. Use cases проверяют права (`hasPermission`, `assertPermission`,
  `canActInRegion`), а не названия ролей. `requirePermission` в роутерах лишь отказывает пораньше, решающая проверка — в use case.
- Возврат денег отдельным правом не выдаётся: он происходит только при отмене оплаченного заказа его владельцем
  или сотрудником региона доставки с правом `orders.cancel_any` (менеджер, администратор).
  Для поддержки чужой заказ невидим (`404`).

### Регионы

- **Регион** — код вида ISO 3166-2 (`RU-MOW`, `RU-SPE`; регистр не важен, хранится в верхнем регистре,
  `shared/domain/Region.ts`). Он есть у пользователя (`users.users.region`) и у заказа.
- **Регион заказа** — регион доставки из адреса, который покупатель указывает при оформлении
  (`POST /orders {deliveryAddress: {region, city, line, postalCode?}}`, value object `orders/domain/DeliveryAddress.ts`).
  После оформления адрес и регион не меняются.
- **Права на чужие заказы и платежи региональные**: `orders.view_any`, `orders.cancel_any`, `orders.assemble`,
  `orders.deliver`, `payments.view_any` действуют, только если регион сотрудника совпадает с регионом заказа
  (`canActInRegion`). Заказ или платёж другого региона выглядит как несуществующий (`404`), а списки
  (`GET /orders`, `GET /payments`) фильтруются по региону в запросе к БД — фильтр `customerId` не выводит за его пределы.
- **Закрыто по умолчанию**: сотрудник без региона не видит ни чужих заказов, ни чужих платежей (пустые списки,
  `404`), пока администратор не назначит регион. Заказы, оформленные до появления адресов (без региона),
  видит только их покупатель.
- **Покупатель** по-прежнему видит только свои заказы и платежи; его собственный регион (необязательный,
  указывается при регистрации) на доступ не влияет.
- **Платежи**: контекст payments не обращается к orders при чтении. Регион заказа приходит через
  `OrdersApi.lockOrderForPayment` (`deliveryRegion`) при создании платежа и хранится в платеже (`orderRegion`);
  регион заказа неизменен, поэтому копия не устаревает.
- Регион назначает администратор: `PUT /users/:id/region {"region":"RU-MOW"}` (`null` — снять), `ChangeUserRegion`.
  Себе регион сменить нельзя (`409 CANNOT_CHANGE_OWN_REGION`) — иначе администратор обошёл бы ограничение.
  Регион действует сразу: `AuthenticateToken` берёт его из базы. Регион первого администратора задаёт `ADMIN_REGION`
  (назначается и уже существующему администратору без региона).
- Роль назначает администратор: `PUT /users/:id/role` (`ChangeUserRole`). Сменить роль самому себе нельзя
  (`409 CANNOT_CHANGE_OWN_ROLE`), чтобы не остаться без администратора. Новая роль действует сразу:
  `AuthenticateToken` берёт роль из базы, а не из токена.

## Ключевые сценарии и согласованность

- **Оформление заказа** (`PlaceOrder`): в одной транзакции каталог блокирует строки товаров
  (в порядке id — без взаимоблокировок), проверяет и списывает остатки, фиксирует цены;
  создаётся заказ `pending_payment`, корзина очищается. Не хватает хотя бы одного товара —
  не списывается ничего (`409 INSUFFICIENT_STOCK`).
- **Жизненный цикл заказа:** статусы `pending_payment → paid → delivered`, а `pending_payment` и `paid`
  могут перейти в `cancelled`. Отдельно от статуса есть **этап сборки** — признак «сборка начата»
  (`assemblyStartedAt`, `Order.startAssembly`). Его ставит администратор (право `orders.assemble`):
  `POST /orders/:id/assembly` (`StartOrderAssembly`, событие `orders.OrderAssemblyStarted`). Сборку можно
  начать для неоплаченного и оплаченного заказа, один раз; для отменённого или доставленного —
  `409 ORDER_NOT_ASSEMBLABLE`. Неоплаченный собираемый заказ по-прежнему можно оплатить.
  Доставленным заказ отмечает администратор: `POST /orders/:id/deliver` (`MarkOrderDelivered`),
  и только оплаченный и с начатой сборкой (`409 ORDER_NOT_DELIVERABLE`).
- **Правила отмены** (инвариант агрегата `Order.cancel`):
  - заказ отменяется, **только пока сборка не началась** — и оплаченный, и неоплаченный;
    после начала сборки — `409 ORDER_ASSEMBLY_STARTED`;
  - доставленный заказ отменить нельзя (`409 ORDER_ALREADY_DELIVERED`), отменённый повторно — тоже
    (`409 ORDER_NOT_CANCELLABLE`);
  - **причина отмены обязательна**: её передаёт тот, кто отменяет (`{reason}`, 1–500 символов, иначе `400`).
    Причина хранится в заказе (`cancellationReason`) и уходит в событие `OrderCancelled`.
  - Начало сборки и отмена блокируют строку заказа, поэтому не проходят одновременно.
- **Отмена** (`CancelOrder`): покупатель отменяет свои заказы, администратор — любые (менеджер и поддержка — нет). В одной транзакции:
  заказ блокируется и отменяется, остатки возвращаются на склад, публикуется `OrderCancelled` с причиной.
  Если по заказу поступали деньги (оплачен полностью или частично), в событии есть `refundMinor` — сумма всех
  засчитанных платежей — и `currency`. Контекст payments (`RefundOrderPayment`) возвращает **все успешные платежи
  по заказу**, каждый **в валюте заказа и через того же провайдера, которым он был сделан**: `CardPaymentGateway.refund`
  для карты, `PayPalGateway.refund` (PayPal `POST /v2/payments/captures/{id}/refund`) для PayPal. Сумма успешных
  и уже возвращённых платежей сверяется с `refundMinor`: расхождение откатывает отмену.
  **Причина отмены передаётся в возврат**: провайдеру (`reason`; у PayPal — `note_to_payer`, обрезается до
  255 символов), в платёж (`refundReason`, в `PaymentDto` — `refund.reason`) и в событие `PaymentRefunded` (по событию на платёж).
  Платежи переходят в `refunded`. Если провайдер отказал хотя бы в одном возврате, транзакция откатывается целиком:
  заказ остаётся неотменённым, остатки не возвращаются (`409 REFUND_FAILED`). Уже выполненные провайдерами
  возвраты при повторной отмене не задвоятся: ключ идемпотентности возврата — `refund-<paymentId>`.
  Незавершённые PayPal-платежи отменённого заказа так и не будут списаны: capture их отклонит.
- **Уведомление покупателю** (`notifications`, `NotifyOrderCancelled`): по `OrderCancelled` берёт email
  из контекста users и формирует письмо: кто отменил, **причина отмены** и сумма возврата, если он был. Отправка выполняется
  через `TransactionManager.afterCommit` — только после успешной фиксации транзакции отмены,
  поэтому при откате письмо не уходит. Отправка — заглушка `ConsoleNotificationSender` (пишет в лог).
- **Оплата** (`PayOrder`): способ выбирает покупатель — `card` или `paypal`. У платежа единый жизненный цикл
  `pending → succeeded | declined` для обоих способов.
- **Оплата частями.** Заказ можно оплачивать несколькими платежами, в том числе разными способами
  (например, часть картой, остаток через PayPal).
  - Сумму платежа задаёт `amountMinor` в `POST /payments`; без неё оплачивается весь неоплаченный остаток.
  - **Переплата запрещена:** платёж должен быть больше нуля и не больше остатка (`409 PAYMENT_EXCEEDS_OUTSTANDING`).
    Остаток проверяется под блокировкой строки заказа (`OrdersApi.lockOrderForPayment` отдаёт `amountMinor`,
    `paidMinor`, `outstandingMinor`), поэтому параллельные платежи не превысят сумму заказа.
  - Учёт оплаты ведёт контекст orders: на каждое `PaymentSucceeded` `MarkOrderPaid` засчитывает платёж
    (`Order.recordPayment`, таблица `orders.order_payments`, повтор по тому же `paymentId` не засчитывается)
    и публикует `orders.OrderPaymentReceived`. **Заказ оплачен, когда сумма успешных платежей не меньше суммы заказа**
    (с запретом переплаты — равна ей): тогда статус `paid`, `paidAt` и событие `orders.OrderPaid` со списком платежей.
    Агрегат сам тоже отклоняет переплату и платёж в чужой валюте.
  - Пока заказ оплачен частично, он остаётся `pending_payment`; в `OrderDto` есть `paidMinor`, `outstandingMinor`
    и `payments`. Минимальная сумма (100 ₽ / 2 $ / 2 €) относится к сумме заказа, а не к отдельному платежу.
  - Незавершённый PayPal-платёж остаток не резервирует: при capture остаток проверяется снова, и если заказ
    тем временем доплатили другим способом, деньги не списываются (`declineReason: "amount_exceeds_outstanding"`).
  - При отмене возвращаются все успешные платежи (см. «Отмена»).
  - **Карта** — один шаг: реквизиты проверяются в домене (Луна, срок, CVC), шлюз списывает деньги
    сразу. Хранятся только бренд и последние 4 цифры. Заглушка: карта на `0002` — отказ,
    на `9995` — недостаточно средств.
  - **PayPal** — два шага, как в настоящем PayPal: `PayOrder` создаёт checkout и возвращает платёж
    в статусе `pending` с `nextAction.url` (страница подтверждения PayPal); покупатель подтверждает
    оплату и возвращается на `PAYPAL_RETURN_URL`; фронтенд вызывает
    `POST /payments/:id/capture` (`CapturePayPalPayment`), и только тогда деньги списываются.
    Если заказ к этому моменту отменён, оплачен или платёж больше остатка — списания нет, платёж отклоняется.
- **Два провайдера — два порта.** `CardPaymentGateway` (charge) и `PayPalGateway`
  (createCheckout / capture) описаны в терминах контекста payments. API PayPal со своими
  форматами (суммы строками `"1234.50"`, `links[rel=approve]`, статусы `CREATED/APPROVED/COMPLETED`,
  ошибки `ORDER_NOT_APPROVED`, `INSTRUMENT_DECLINED`) смоделирован в
  `infrastructure/paypal/PayPalOrdersApi.ts` и переводится в порт адаптером `PayPalGatewayAdapter`.
  Заглушка `FakePayPalApi` + страница `/paypal-sandbox/checkoutnow?token=…[&action=decline|cancel]`
  имитируют PayPal; для реального PayPal достаточно HTTP-клиента, реализующего `PayPalOrdersApi`.
- **Многовалютность.**
  - `Money` в общем ядре — это сумма и валюта; сложить или сравнить суммы в разных валютах нельзя
    (`CurrencyMismatchError`), конвертации нет нигде.
  - У товара цена с валютой; в `PATCH /products/:id` `priceMinor` и `currency` меняются только вместе.
  - **В одном заказе нельзя смешивать валюты** — это инвариант агрегата `Order`: валюта заказа — валюта
    его позиций, иначе `400 MIXED_CURRENCIES`. `AddCartItem` заранее не пускает в корзину товар в другой
    валюте. Если администратор сменил валюту товара, который уже лежит в корзине, `GET /cart` покажет
    `mixedCurrencies: true` и итоги по каждой валюте (`totals`), а оформление откажет, и списание
    остатков откатится вместе с транзакцией.
  - **Платёж и возврат проходят в валюте заказа.** `OrdersApi` отдаёт сумму и валюту заказа, `PayOrder`
    передаёт их провайдеру. `Order.recordPayment` засчитывает платёж только в валюте заказа и не больше остатка.
    `CapturePayPalPayment` сверяет валюту заказа и фактически списанную PayPal сумму. Возврат идёт
    в валюте платежа, а `RefundOrderPayment` проверяет, что она совпадает с валютой из `OrderCancelled`.
    Заглушки провайдеров отклоняют возврат в чужой валюте.
  - Письмо об отмене показывает сумму возврата в валюте заказа (`formatMoney`: `1 234,50 ₽`, `19,99 $`, `42,50 €`).
- **Стоимость заказа и скидки.** Сумма позиций («цена × количество») — `subtotal`; из неё вычитается скидка,
  результат — `total`, сумма заказа.
  - Скидка 10% — если сумма позиций **больше** 5000 ₽ (эквивалент для других валют — 100 $ и 100 €, в той же
    пропорции, что и минимальная сумма оплаты, без пересчёта по курсу).
  - Скидка 20% — по промокоду `SALE20`, который покупатель вводит при оформлении: `POST /orders {"promoCode":"SALE20"}`.
    Регистр и пробелы по краям не важны; неизвестный промокод — `400 INVALID_PROMO_CODE`, и тогда ничего
    не списывается со склада.
  - Скидки не складываются: применяется большая (при равенстве — промокод). Скидка не больше 50% суммы позиций.
    Сумма скидки округляется до копейки/цента «половина — вверх».
  - Правило живёт в домене orders: `orders/domain/Discount.ts` и `PromoCode.ts`. `Order.place` выбирает скидку
    и фиксирует её в заказе. При чтении из базы скидка не пересчитывается по текущим правилам, а только проверяется
    на согласованность (`total = subtotal − discount`, скидка ≤ 50%). То же проверяют CHECK-ограничения миграции 007.
  - **Оплата, возврат и минимальная сумма работают с суммой после скидки:** `OrdersApi` отдаёт в payments `total`,
    платежи в сумме не могут её превысить, `refundDue()` возвращает полученное, минимум 100 ₽ / 2 $ / 2 € сравнивается
    с ней. Например, 110 ₽ с `SALE20` — это 88 ₽, и такой заказ оплатить нельзя.
  - В `OrderDto` есть `subtotalMinor`, `discount {kind, percent, amountMinor}`, `promoCode` и `totalMinor`. В событии
    `OrderPlaced` есть `subtotalMinor`, `discountMinor` и `totalMinor`. Во всех событиях orders `totalMinor` —
    сумма после скидки. Корзина (`GET /cart`) показывает суммы без скидки: скидка известна только при оформлении.
- **Минимальная сумма оплаты.** Заказ нельзя оплатить, если его сумма (после скидки) меньше 100 ₽, 2 $ или 2 €
  (минимум задан для каждой валюты отдельно, без пересчёта по курсу).
  - Правило принадлежит контексту orders: `orders/domain/MinimumPayment.ts` и `Order.assertPayable()`.
    Его соблюдает и `Order.recordPayment`.
  - Контекст payments не дублирует правило, а получает решение через `OrdersApi.lockOrderForPayment`
    (`meetsMinimumPayment`, `minimumPaymentMinor`).
  - `PayOrder` отказывает **до обращения к провайдеру** (`409 ORDER_BELOW_MINIMUM_PAYMENT`): карта
    не списывается, PayPal-checkout не создаётся. `CapturePayPalPayment` тоже не списывает деньги за такой заказ.
  - Оформить такой заказ можно. В `OrderDto` есть `meetsMinimumPayment` и `minimumPaymentMinor`, а сам заказ
    можно отменить, и остатки вернутся на склад.
- **События** доставляются синхронно в транзакции публикующего use case. При разделении на
  сервисы `InMemoryEventBus` заменяется на outbox + брокер без изменений в use cases.

## API

Авторизация: `Authorization: Bearer <accessToken>` из `/auth/login`.

| Метод и путь | Кто | Описание |
|---|---|---|
| `POST /auth/register` `{email, password, region?}` | все | регистрация покупателя |
| `POST /auth/login` `{email, password}` | все | токен доступа |
| `GET /auth/me` | авторизованный | текущий пользователь |
| `GET /products?limit&offset` | все | каталог |
| `GET /products/:id` | все | товар |
| `POST /products` `{name, description?, priceMinor, currency, stock}` | админ | создать товар (`currency`: `RUB`/`USD`/`EUR`) |
| `PATCH /products/:id` `{name?, description?, priceMinor?, currency?, stock?}` | админ | изменить товар/остаток; цена — только вместе с валютой |
| `GET /cart` | авторизованный | корзина с текущими ценами, `totals` по валютам |
| `POST /cart/items` `{productId, quantity}` | авторизованный | добавить в корзину; товар в другой валюте — `400 MIXED_CURRENCIES` |
| `PUT /cart/items/:productId` `{quantity}` | авторизованный | изменить количество |
| `DELETE /cart/items/:productId` | авторизованный | убрать позицию |
| `DELETE /cart` | авторизованный | очистить корзину |
| `POST /orders` `{deliveryAddress:{region, city, line, postalCode?}, promoCode?}` | авторизованный | оформить заказ из корзины; регион доставки — из адреса (`400 INVALID_REGION` для некорректного кода); скидка 10% за заказ больше 5000 ₽ (100 $ / 100 €) или 20% по `SALE20` — большая, не больше 50%; неизвестный промокод — `400 INVALID_PROMO_CODE` |
| `GET /orders?limit&offset&customerId` | авторизованный | свои заказы; менеджер и админ — заказы своего региона (фильтр `customerId`) |
| `GET /orders/:id` | владелец / менеджер и админ региона | заказ |
| `POST /orders/:id/cancel` `{reason}` | владелец / менеджер и админ региона | отменить заказ, пока сборка не началась (оплаченный — с возвратом денег); причина обязательна; после начала сборки — `409 ORDER_ASSEMBLY_STARTED` |
| `POST /orders/:id/assembly` | админ региона | отметить «сборка начата»; после этого заказ нельзя отменить |
| `POST /orders/:id/deliver` | админ региона | отметить доставленным оплаченный заказ с начатой сборкой |
| `POST /payments` `{orderId, method:"card", card:{number, expMonth, expYear, cvc, holderName?}, amountMinor?}` | владелец заказа | оплата картой всего остатка или его части (`amountMinor`): `201` успех, `402` отказ, `409 ORDER_BELOW_MINIMUM_PAYMENT` — сумма заказа меньше минимума, `409 PAYMENT_EXCEEDS_OUTSTANDING` — переплата |
| `POST /payments` `{orderId, method:"paypal", amountMinor?}` | владелец заказа | начать оплату PayPal (остаток или его часть): `201`, `status:"pending"`, `nextAction.url` |
| `POST /payments/:id/capture` | плательщик | завершить PayPal-платёж: `200` успех, `402` отказ, `409 PAYPAL_NOT_APPROVED` |
| `GET /payments?limit&offset&orderId&customerId` | авторизованный | свои платежи; поддержка и админ — платежи по заказам своего региона |
| `GET /payments/:id` | плательщик / поддержка и админ региона | платёж (только просмотр) |
| `GET /users?limit&offset` | админ | пользователи |
| `PUT /users/:id/role` `{role}` | админ | назначить роль: `customer`, `manager`, `support`, `admin` |
| `PUT /users/:id/region` `{region}` | админ | назначить регион (`"RU-MOW"`) или снять (`null`); себе — нельзя |
| `GET /paypal-sandbox/checkoutnow?token=…` | — | страница заглушки PayPal (не часть API магазина) |

Ошибки: `{"error": {"code": "...", "message": "..."}}` с кодами 400/401/403/404/409.

Администратор создаётся при старте из `ADMIN_EMAIL`/`ADMIN_PASSWORD`, его регион — `ADMIN_REGION`
(без него администратор не видит ни одного заказа); публичная регистрация создаёт только покупателей.
Менеджеров и сотрудников поддержки назначает администратор через `PUT /users/:id/role`, их регион — через
`PUT /users/:id/region`.
