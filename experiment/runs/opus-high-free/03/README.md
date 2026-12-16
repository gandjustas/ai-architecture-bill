# Shop order service

Веб-сервис управления заказами интернет-магазина: Node.js, TypeScript, Express, PostgreSQL.
Суммы хранятся и передаются целыми числами в минорных единицах своей валюты (копейки для RUB,
центы для USD/EUR) — поля `*Minor`, рядом всегда поле `currency`.

## Валюты

- Поддерживаются `RUB`, `USD`, `EUR` (`src/money.ts`). У каждого товара своя валюта цены.
- Заказ одновалютный: корзина не принимает товар в другой валюте (`409 currency_mismatch`), а оформление
  повторно проверяет это под блокировкой строк товаров (`409 mixed_currencies`) — на случай, если админ
  сменил валюту товара, уже лежащего в корзине. Если корзина стала смешанной, `GET /cart` вернёт
  `mixedCurrencies: true` без общей суммы.
- Валюта заказа фиксируется при оформлении (`orders.currency`). Платёж (карта, PayPal) и возврат идут
  в валюте заказа на его сумму; валюта записывается в `payments.currency` и `refunds.currency`.
  Перед возвратом сверяется, что валюта платежа совпадает с валютой заказа.
- Конвертации валют нет: суммы в разных валютах никогда не складываются.
- Смена валюты товара (`PATCH`) требует одновременно указать новую цену `priceMinor`.
- `npm run migrate` обновляет базу прежних версий: колонки `*_kopecks` переименовываются в `*_minor`,
  существующим строкам проставляется `RUB`.

## Запуск

```bash
cp .env.example .env          # указать DATABASE_URL и JWT_SECRET (32+ символа)
npm install
npm run migrate               # применяет db/schema.sql (идемпотентно)
npm run create-admin -- admin@example.com 'StrongPass123'
npm run dev                   # или: npm run build && npm start
```

## Роли

- **customer** — создаётся при регистрации; каталог, корзина, свои заказы, оплата, отмена.
- **admin** — создаётся только скриптом `create-admin`; управление каталогом, видит и может отменять любые недоставленные заказы, отмечает доставку.

Аутентификация: `Authorization: Bearer <JWT>` (HS256, срок жизни `JWT_TTL_SECONDS`).
Пользователь перечитывается из БД на каждый запрос, поэтому смена роли действует сразу.

## API

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/api/auth/register` | все | `{email, password}` → `{token, user}` |
| POST | `/api/auth/login` | все | `{email, password}` → `{token, user}` |
| GET | `/api/auth/me` | авторизованные | текущий пользователь |
| GET | `/api/products?limit&offset&includeInactive&currency` | все | каталог (снятые с продажи — только админу) |
| GET | `/api/products/:id` | все | товар |
| POST | `/api/products` | admin | `{name, description?, priceMinor, currency, stock, isActive?}` |
| PATCH | `/api/products/:id` | admin | частичное обновление тех же полей (`currency` — только вместе с `priceMinor`) |
| DELETE | `/api/products/:id` | admin | снять с продажи (мягкое удаление) |
| GET | `/api/cart` | авторизованные | корзина: `{items, currency, totalMinor, mixedCurrencies}` |
| PUT | `/api/cart/items/:productId` | авторизованные | `{quantity}` — установить количество |
| DELETE | `/api/cart/items/:productId` | авторизованные | убрать позицию |
| DELETE | `/api/cart` | авторизованные | очистить корзину |
| POST | `/api/orders` | авторизованные | оформить заказ из корзины |
| GET | `/api/orders?status&currency&userId&limit&offset` | авторизованные | свои заказы; админ — все (`userId` только для админа) |
| GET | `/api/orders/:id` | владелец / admin | заказ с позициями и попытками оплаты |
| POST | `/api/orders/:id/pay` | владелец | `{method: "card", card: {number, expMonth, expYear, cvc, holder?}}` → `200` или `{method: "paypal"}` → `202 {order, payment: {approveUrl, …}}` |
| POST | `/api/orders/:id/paypal/capture` | владелец | списать деньги после подтверждения в PayPal |
| POST | `/api/orders/:id/cancel` | владелец / admin | отмена недоставленного заказа; оплаченный — с возвратом денег |
| POST | `/api/orders/:id/deliver` | admin | отметить оплаченный заказ доставленным |

Ошибки: `{"error": {"code", "message", "details?"}}`. Чужой заказ для покупателя — `404`, а не `403`,
чтобы не раскрывать существование заказов.

## Жизненный цикл заказа

```
awaiting_payment ──card pay / paypal capture──> payment_processing ──ok──> paid ──deliver──> delivered (финал)
       │                                              └──declined/error──> awaiting_payment
       │                                                                    paid ──cancel──> refund_processing
       │                                                                                        ├─ok──> cancelled
       │                                                                                        └─fail─> paid
       └──cancel──> cancelled
```

Любая отмена возвращает остатки на склад и ставит покупателю уведомление.

Способ оплаты выбирает покупатель в `POST /orders/:id/pay` (`method`). Логика оплаты — в
`src/services/payments.ts`; общий инвариант для обоих способов: перед любым вызовом, который
списывает деньги, заказ атомарно переводится в `payment_processing`.

- **Оформление** — одна транзакция: строки корзины и товаров блокируются `FOR UPDATE` в порядке `id`,
  проверяются остатки, создаётся заказ со снимком названия и цены, остатки списываются, корзина очищается.
  При нехватке — `409 insufficient_stock` со списком проблемных позиций. Остаток не может уйти в минус
  (плюс `CHECK (stock >= 0)` в схеме).
- **Оплата** — заказ атомарно переводится в `payment_processing` условным `UPDATE`; повторная оплата
  или отмена в это время получают `409`. Вызов шлюза идёт вне транзакции, без удержания блокировок.
  Результат пишется в `payments` (только последние 4 цифры карты), заказ — в `paid` либо обратно
  в `awaiting_payment`. Уникальный частичный индекс не даёт записать две успешные оплаты одного заказа.
- **Отмена неоплаченного** — одна транзакция: остатки на склад, незавершённая PayPal-попытка → `cancelled`,
  уведомление в outbox.
- **Отмена оплаченного** (`src/services/cancellation.ts`) — в три шага, без открытой транзакции во время
  вызова провайдера: (1) `paid → refund_processing` + строка `refunds` со статусом `pending`;
  (2) возврат через того же провайдера, которым платили: карта — `PaymentGateway.refund` по id списания,
  PayPal — `refundCapture` по id capture; ключ идемпотентности `refund-payment-<paymentId>` общий для всех
  повторов, поэтому один платёж не вернётся дважды; (3) успех — возврат `succeeded`, остатки на склад,
  заказ `cancelled`, уведомление; неудача — возврат `failed`, заказ снова `paid`, ответ `502 refund_failed`,
  отмену можно повторить. Пока заказ в `refund_processing`, доставка и повторная отмена получают `409`.
- **Доставка** — `POST /orders/:id/deliver` (admin), только из `paid`. После неё отмена — `409 order_delivered`.
- **Уведомления** (`src/notifications`) — transactional outbox: строка `notifications` пишется в той же
  транзакции, что и отмена, и отправляется после коммита; фоновый диспетчер раз в 10 с досылает
  неотправленное (до 5 попыток, `FOR UPDATE SKIP LOCKED`). Отправка — заглушка `LogNotificationSender`,
  письмо пишется в лог.
- Корзина не резервирует товар: проверка в `PUT /cart/items` мягкая, окончательная — при оформлении.

## PayPal (заглушка)

`src/payments/paypal.ts`, интерфейс `PaypalClient` повторяет форму PayPal Orders v2 API. В отличие от
карты это редирект-сценарий в два шага:

1. `POST /api/orders/:id/pay {"method": "paypal"}` — создаётся заказ в PayPal (`createOrder`), в `payments`
   пишется попытка со статусом `pending`, в ответе `payment.approveUrl`. Заказ магазина остаётся
   `awaiting_payment`: покупатель ещё может передумать, заплатить картой или отменить заказ.
   Повторный вызов заменяет незавершённую PayPal-попытку новой.
2. Покупатель подтверждает оплату на странице PayPal; PayPal возвращает его на `PAYPAL_RETURN_URL?token=…`.
3. `POST /api/orders/:id/paypal/capture` — `captureOrder`, только здесь списываются деньги.
   `PayPal-Request-Id` = `capture-<paymentId>`, поэтому повтор после потерянного ответа идемпотентен.
   Если покупатель ещё не подтвердил — `409 paypal_not_approved` с `approveUrl`, попытка остаётся `pending`.

Подтверждение без capture денег не списывает, поэтому при оплате картой или отмене заказа
`pending`-попытка PayPal просто помечается `cancelled`.

Страница подтверждения в заглушке: `GET /stub/paypal/checkoutnow?token=<id>&decision=approve|decline_funding|cancel`
(`decline_funding` → при capture `402 payment_declined`). Состояние заглушки хранится в памяти процесса.

## Карточный шлюз (заглушка)

`src/payments/gateway.ts`, интерфейс `PaymentGateway`. Карта проверяется по Луну и сроку действия.
Тестовые номера:

| Номер | Результат |
|---|---|
| `4242 4242 4242 4242` | успех |
| `4000 0000 0000 0002` | отказ `card_declined` → `402` |
| `4000 0000 0000 9995` | отказ `insufficient_funds` → `402` |
| `4000 0000 0000 0119` | сбой шлюза → `502` |

## Ограничения и что доделать для продакшена

- Если процесс упадёт между вызовом шлюза и записью результата, заказ останется в `payment_processing`.
  С реальным шлюзом нужна сверка (reconciliation) по `idempotencyKey`/вебхукам; там же — обработка
  неопределённого исхода при таймауте вместо немедленного возврата в `awaiting_payment`.
- Аналогично, падение процесса во время возврата оставит заказ в `refund_processing` с `pending`-возвратом;
  нужна сверка с провайдером (повтор безопасен благодаря ключу `refund-payment-<paymentId>`).
  Поддерживается только полный возврат.
- PayPal: нужны вебхуки (`PAYMENT.CAPTURE.COMPLETED`) на случай, если покупатель не вернулся на сайт,
  а также проверка, что валюта доступна для мерчанта (заглушка принимает RUB, USD, EUR). Роутер `/stub/paypal` нельзя
  подключать с настоящим клиентом.
- Карточные данные проходят через сервис — в реальной интеграции лучше токенизация на стороне шлюза (PCI DSS).
- Нет автоотмены неоплаченных заказов по таймауту, rate limiting на `/auth/*`, refresh-токенов и тестов.
