# Orders service

Сервис управления заказами интернет-магазина: Node.js, TypeScript, Express, PostgreSQL.
Все суммы хранятся целым числом минимальных единиц валюты — копеек или центов (`priceKopecks`, `totalKopecks`,
`amountKopecks`); рядом всегда лежит код валюты `currency`: `RUB`, `USD` или `EUR`.

## Запуск

```bash
npm install
npm run build
DATABASE_URL=postgres://... npm start   # порт из PORT, по умолчанию 4206
npm test                                # нужна DATABASE_URL; тесты пересоздают схему public
```

Переменные окружения (если не заданы, берутся из `.env`): `DATABASE_URL`, `PORT`, `TOKEN_SECRET`,
`ADMIN_EMAIL` / `ADMIN_PASSWORD` — администратор создаётся при старте. Миграции применяются автоматически.

## Архитектура (ports and adapters)

```
src/
  shared/      общее ядро: доменные ошибки, Actor/роли, копейки; порты TransactionManager/Clock/IdGenerator;
               Postgres (пул + транзакция через AsyncLocalStorage), мигратор; HTTP-хелперы, маппинг ошибок
  users/       регистрация, вход, токены, роли customer/manager/support/admin и их назначение
  catalog/     товары, цена, остаток; публичный CatalogApi (getProducts / reserveStock / releaseStock)
  orders/      корзина, заказы, отмена; порт CatalogGateway; публичный OrdersApi для оплаты
  payments/    оплата картой и PayPal, возвраты; публичный PaymentsApi; порты шлюзов и OrdersPort
  notifications/ уведомления покупателю (почта — заглушка), подписан на события orders
  bootstrap/   composition root: сборка зависимостей, адаптеры между контекстами, Express-приложение
```

Каждый контекст разделён на `domain` (сущности, правила, интерфейсы репозиториев — без внешних зависимостей),
`application` (use cases и порты), `infrastructure` (Pg-репозитории, внешние сервисы) и `http` (контроллеры,
которые вызывают только use cases). Контексты не импортируют друг друга: orders описывает нужный ему порт
`CatalogGateway`, payments — порт `OrdersPort`, а адаптеры к публичным API других контекстов живут в
`src/bootstrap/adapters`. Правила проверяются тестом `test/architecture.test.ts`.

Согласованность: оформление заказа (списание остатков с блокировкой строк товаров в порядке id + создание заказа +
очистка корзины), отмена (возврат остатков) и оплата (блокировка заказа, платёж, перевод в `paid`) выполняются
в одной транзакции БД. Уникальный индекс не даёт записать два успешных платежа на заказ.

## API

| Метод | Путь | Доступ |
|---|---|---|
| POST | `/auth/register` `{email, password, name?}` | все (создаёт покупателя) |
| POST | `/auth/login` `{email, password}` → `{token, user}` | все |
| GET | `/auth/me` | авторизованные |
| GET | `/users` — список пользователей | admin |
| PUT | `/users/:id/role` `{role: "customer" \| "manager" \| "support" \| "admin"}` | admin (кроме своей роли) |
| GET | `/products`, `/products/:id` | все |
| POST | `/products` `{name, description?, priceKopecks, currency?, stock}` (по умолчанию `RUB`) | admin |
| PATCH | `/products/:id` | admin |
| GET / DELETE | `/cart` | покупатель |
| POST | `/cart/items` `{productId, quantity}` | покупатель |
| PUT / DELETE | `/cart/items/:productId` | покупатель |
| POST | `/orders` — оформить заказ из корзины | авторизованные |
| GET | `/orders`, `/orders/:id` — свои; manager и admin видят все | авторизованные |
| POST | `/orders/:id/cancel` `{reason}` — неоплаченный или оплаченный (с возвратом денег), пока не началась сборка | владелец или admin |
| POST | `/orders/:id/assembly` — начать сборку заказа | manager или admin |
| POST | `/orders/:id/deliver` — отметить оплаченный заказ доставленным | admin |
| GET | `/notifications` — свои уведомления | авторизованные |
| POST | `/orders/:id/payment` `{method: "card", cardNumber, expMonth, expYear, cvc, cardHolder?}` | владелец |
| POST | `/orders/:id/payment` `{method: "paypal", returnUrl?, cancelUrl?}` → `pending` + `approvalUrl` | владелец |
| POST | `/payments/:id/capture` — завершить PayPal-платёж после подтверждения | владелец |
| GET | `/payments?orderId=&status=&method=` — свои; support и admin видят все | авторизованные |
| GET | `/payments/:id` | плательщик, support или admin |

Заглушка шлюза одобряет любую валидную (Luhn) карту, кроме `4000000000000002` (card_declined) и
`4000000000009995` (insufficient_funds) — на них возвращается 402, заказ остаётся неоплаченным.

**Минимальная сумма оплаты:** 100 ₽, 2 $ или 2 € — в зависимости от валюты заказа (`MINIMUM_PAYMENT_KOPECKS`
в домене payments, проверка в `assertOrderPayable`). Заказ на меньшую сумму оформить можно, но оплата любым способом
(карта, старт и capture PayPal) отклоняется с 409 `order_amount_below_minimum` (в `details` — сумма, валюта и минимум)
до обращения к провайдеру: платёж не создаётся, деньги не списываются. Такой заказ покупатель может отменить.
Курсы не используются: минимум задан отдельно для каждой валюты.

### Способы оплаты

Покупатель выбирает способ полем `method` (без него — `card`).

- **card** — синхронно: порт `PaymentGateway`, заглушка `StubPaymentGateway`.
- **paypal** — в два шага, как у настоящего PayPal: магазин создаёт платёж у провайдера и получает
  `approvalUrl`; покупатель подтверждает оплату на стороне PayPal; затем `POST /payments/:id/capture`
  списывает деньги и переводит заказ в `paid`. Порт `WalletGateway` описан в терминах контекста payments;
  `PaypalGatewayAdapter` переводит его в API заглушки `StubPaypalApi` (суммы — десятичные строки
  `"123.45"`, статусы CREATED/APPROVED/COMPLETED, ошибки ORDER_NOT_APPROVED/INSTRUMENT_DECLINED).
  Страница подтверждения имитируется песочницей `/paypal-sandbox/checkoutnow` (`POST .../approve {token, payerEmail}`);
  плательщик `declined@paypal.test` получает отказ. Если заказ отменили или оплатили картой до capture,
  деньги через PayPal не списываются, платёж помечается `declined`. Базовый адрес ссылок — `PUBLIC_URL`.

### Отмена заказа и возврат денег

Статусы заказа: `pending_payment → paid → delivered`, отмена возможна из `pending_payment` и `paid`, но только
пока не началась сборка. Доставленный заказ отменить нельзя (409). При отмене оплаченного заказа `CancelOrder` в одной транзакции:
блокирует заказ, через порт `PaymentsGateway` просит контекст payments вернуть деньги, возвращает остатки на склад
и сохраняет заказ со ссылкой `refundId`. Payments выбирает провайдера возврата по способу оплаты
(`RefundGateways: Record<PaymentMethod, RefundGateway>`): карта — `StubPaymentGateway.refund`, PayPal —
`POST /v2/payments/captures/{id}/refund` заглушки. Если провайдер отказал, ничего не меняется и возвращается 502
`refund_failed` (тестовая карта `4000000000000259` проходит оплату, но не возврат).

После коммита orders публикует событие `orders.order_cancelled`; composition root подписывает на него контекст
notifications, который берёт email покупателя через порт `RecipientDirectory` (адаптер к users), отправляет письмо
через `NotificationSender` (заглушка `StubNotificationSender`, при запуске сервера пишет в лог) и сохраняет его в истории.

### Многовалютность

- У цены товара есть валюта (`RUB`, `USD`, `EUR`; регистр не важен, иное — 400 `invalid_currency`). Существующие
  товары миграция `catalog_002_currency` переводит в `RUB`.
- В одной корзине и одном заказе — одна валюта. Добавление товара в другой валюте: 409 `mixed_currencies`.
  Если админ сменил валюту товара, уже лежащего в корзине, `GET /cart` покажет `mixedCurrencies: true`
  (`currency` и `totalKopecks` — `null`), а оформление вернёт 409 `mixed_currencies` без изменения остатков.
  Инвариант проверяет агрегат `Order.place` (`commonCurrency` в домене orders), корзина лишь сообщает об ошибке раньше.
- Заказ хранит свою валюту. Платёж создаётся в валюте заказа: карточный шлюз списывает в ней, PayPal получает
  `amount.currency_code`; при capture сумма и валюта сверяются с платежом.
- Возврат идёт в валюте платежа (= заказа): домен payments (`assertRefundable`) и orders (`Order.cancel`)
  отклоняют возврат в другой валюте или на другую сумму. Письмо об отмене показывает сумму со знаком валюты
  (`99,98 $`, `37,50 €`, `30 001,98 ₽`).
- Конвертации валют нет: цена задаётся в одной валюте, курсы не используются.

### Роли

| Роль | Заказы | Платежи | Прочее |
|---|---|---|---|
| `customer` | видит и отменяет только свои | видит только свои | корзина, оформление, оплата |
| `manager` | видит все; отменять чужие и отмечать доставку не может (403) | только свои | — |
| `support` | только свои | видит все (`GET /payments`, `GET /payments/:id`); возвраты делать не может | — |
| `admin` | видит все, отменяет любые (с возвратом денег), отмечает доставку | видит все | каталог, роли пользователей |

- Регистрация всегда создаёт покупателя; роль назначает администратор через `PUT /users/:id/role`. Роль читается из БД
  при каждом запросе, поэтому изменение действует сразу, без повторного входа. Менять свою роль администратору
  нельзя (409), чтобы не остаться без администраторов. Миграция `users_002_staff_roles` расширяет CHECK на роли.
- Права описаны в доменах контекстов, а не в HTTP-слое: `OrderAccessPolicy` (orders) и `PaymentAccessPolicy` (payments).
  Общее ядро знает только список ролей (`Role`, `Actor`).
- Запрет возврата для поддержки проверяется дважды: orders не даёт отменить чужой заказ (для support он не виден, 404),
  а payments при `refundPayment` проверяет, кто запросил возврат (`requestedBy`): плательщик или администратор,
  иначе 403 `refund_forbidden`.

### Сборка заказа и причина отмены

- У заказа есть признак «сборка начата» (`assemblyStarted`, `assemblyStartedAt` в ответе). Его выставляют менеджер
  или администратор: `POST /orders/:id/assembly` (покупателю и поддержке — 403). Начать сборку можно у неоплаченного
  и у оплаченного заказа и только один раз (повтор — 409 `assembly_already_started`); у отменённого или
  доставленного — 409 `order_not_assemblable`. Доставка без явной сборки ставит признак автоматически.
- Отменить заказ — и оплаченный, и неоплаченный — можно только пока сборка не началась; после — 409
  `order_assembly_started`, в том числе для администратора. Неоплаченный собираемый заказ можно оплатить.
  Сборка и отмена блокируют строку заказа (`FOR UPDATE`), поэтому при гонке побеждает ровно одна из них.
- Причину отмены передаёт отменяющий: `POST /orders/:id/cancel {"reason": "..."}`, обязательна, 1..255 символов
  (лимит записки к возврату у PayPal), пробелы нормализуются; иначе 400 `invalid_cancellation_reason` — до обращения
  к провайдеру. Причина сохраняется в заказе (`cancellationReason`), передаётся в возврат (поле `reason` возврата и
  запрос к провайдеру: карточный шлюз, `note_to_payer` у PayPal), в событие `orders.order_cancelled` и в письмо
  покупателю («Причина отмены: …»). Миграция `orders_004_assembly_and_cancellation_reason` добавляет колонки;
  отменённые раньше заказы остаются без причины, доставленные считаются собранными.

