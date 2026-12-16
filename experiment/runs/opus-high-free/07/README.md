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

## Стоимость заказа и скидки

Правила — в `src/pricing.ts`, расчёт выполняется один раз при оформлении и фиксируется в заказе:

- `subtotalMinor` = Σ цена × количество;
- скидка за объём **10%**, если `subtotalMinor` строго больше 5000 RUB (эквиваленты: 100 USD, 100 EUR —
  то же соотношение 50:1, что и у минимальной суммы оплаты; курс не используется);
- скидка по промокоду **SALE20 — 20%**; промокод передаётся при оформлении: `POST /api/orders {"promoCode": "SALE20"}`
  (регистр и пробелы не важны); неизвестный промокод — `422 invalid_promo_code`, а не молчаливое игнорирование;
- скидки не складываются — применяется наибольшая; скидка не больше 50% от `subtotalMinor`;
- скидка округляется вниз до целой копейки/цента;
- `totalMinor` = `subtotalMinor` − `discountMinor` — **сумма к оплате**. По ней идут оплата картой и PayPal,
  возврат (возвращается фактически списанная сумма платежа, т. е. сумма после скидки) и правило
  минимальной суммы оплаты.

В заказе: `subtotalMinor`, `discountMinor`, `discountType` (`volume` | `promo` | `null`), `discountPercent`,
`promoCode`, `totalMinor`. В БД инварианты закреплены `CHECK`: `total = subtotal − discount`, скидка ≤ 50%.
`GET /api/cart?promoCode=SALE20` показывает предварительный расчёт по тем же правилам (`promoCodeValid`).
Старые заказы при миграции получают `subtotal = total`, скидку 0.

## Минимальная сумма оплаты

Заказ, у которого сумма **после скидки** (`totalMinor`) меньше 100 RUB / 2 USD / 2 EUR, оплатить нельзя
ни картой, ни через PayPal — `422 amount_below_minimum` с `{currency, totalMinor, minimumMinor}`. Пороги
заданы явно для каждой валюты (`MIN_PAYMENT_MINOR` в `src/money.ts`), а не пересчитываются по курсу.
Проверка в `src/services/payments.ts` перед любым обращением к провайдеру (для PayPal — ещё до создания
PayPal-заказа). Оформить такой заказ можно, оплатить — нет; его можно отменить. Корзина заранее
сообщает `minimumPaymentMinor` и `meetsMinimumPayment` (с учётом скидки).

## Запуск

```bash
cp .env.example .env          # указать DATABASE_URL и JWT_SECRET (32+ символа)
npm install
npm run migrate               # применяет db/schema.sql (идемпотентно)
npm run create-admin -- admin@example.com 'StrongPass123'
npm run dev                   # или: npm run build && npm start
```

## Роли и права

Код проверяет права (permissions), а не названия ролей; таблица «роль → права» — одна, в
`src/permissions.ts`. `GET /api/auth/me` возвращает права текущего пользователя.

| Право | customer | manager | support | admin |
|---|:-:|:-:|:-:|:-:|
| `cart:use` — корзина, оформление | ✔ | | | ✔ |
| `orders:read:own` — свои заказы | ✔ | | | ✔ |
| `orders:read:any` — все заказы | | ✔ | | ✔ |
| `orders:pay:own` — оплата своего заказа | ✔ | | | ✔ |
| `orders:cancel:own` — отмена своего заказа | ✔ | | | ✔ |
| `orders:cancel:any` — отмена любого заказа | | | | ✔ |
| `refunds:create` — возврат (нужен для отмены оплаченного) | ✔ | | | ✔ |
| `payments:read:any` — платежи и возвраты | | ✔ | ✔ | ✔ |
| `orders:assemble` — отметка «сборка начата» | | | | ✔ |
| `orders:deliver` — отметка доставки | | | | ✔ |
| `catalog:manage` — управление каталогом | | | | ✔ |
| `users:manage` — пользователи и роли | | | | ✔ |

- **Покупатель** видит только свои заказы; чужой заказ для него — `404`.
- **Менеджер** видит все заказы (вместе с платежами), но ничего не меняет.
- **Поддержка** видит платежи и возвраты через `/api/payments`, но не содержимое заказов. Возврат сделать
  не может: возврат возникает только при отмене оплаченного заказа, а для неё нужны право на отмену
  и `refunds:create`. У `/api/payments` нет ни одного изменяющего метода.
- **Администратор** может отменить любой заказ (оплаченный — с возвратом), пока не началась сборка.
  Ограничение по сборке и доставке — правило жизненного цикла заказа, оно действует для всех ролей.
- Сотрудники (manager, support) не покупатели: корзины и оплаты у них нет.
- Регистрация всегда создаёт покупателя. Первого администратора создаёт `npm run create-admin`,
  остальные роли назначает администратор: `PUT /api/users/:id/role`. Свою роль менять нельзя
  (защита от потери доступа). Роль перечитывается из БД на каждый запрос, смена действует сразу.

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
| GET | `/api/cart?promoCode` | customer / admin | корзина: `{items, currency, subtotalMinor, discountMinor, totalMinor, …}` |
| PUT | `/api/cart/items/:productId` | customer / admin | `{quantity}` — установить количество |
| DELETE | `/api/cart/items/:productId` | customer / admin | убрать позицию |
| DELETE | `/api/cart` | customer / admin | очистить корзину |
| POST | `/api/orders` | customer / admin | `{promoCode?}` — оформить заказ из корзины |
| GET | `/api/orders?status&currency&userId&limit&offset` | customer / manager / admin | свои заказы; manager и admin — все (`userId` только для них) |
| GET | `/api/orders/:id` | владелец / manager / admin | заказ с позициями; платежи видят владелец и роли с `payments:read:any` |
| POST | `/api/orders/:id/pay` | владелец | `{method: "card", card: {number, expMonth, expYear, cvc, holder?}}` → `200` или `{method: "paypal"}` → `202 {order, payment: {approveUrl, …}}` |
| POST | `/api/orders/:id/paypal/capture` | владелец | списать деньги после подтверждения в PayPal |
| POST | `/api/orders/:id/cancel` | владелец / admin | `{reason}` (обязательно, до 255 символов) — отмена, пока не началась сборка; оплаченный — с возвратом денег (нужно `refunds:create`) |
| POST | `/api/orders/:id/start-assembly` | admin | отметить «сборка начата» (необратимо) |
| POST | `/api/orders/:id/deliver` | admin | отметить оплаченный и собранный заказ доставленным |
| GET | `/api/payments?orderId&userId&status&method&currency&limit&offset` | support / manager / admin | платежи с возвратами |
| GET | `/api/payments/:id` | support / manager / admin | платёж с возвратами |
| GET | `/api/users?role&limit&offset` | admin | пользователи |
| PUT | `/api/users/:id/role` | admin | `{role: "customer" \| "manager" \| "support" \| "admin"}` |

Ошибки: `{"error": {"code", "message", "details?"}}`. Чужой заказ для покупателя — `404`, а не `403`,
чтобы не раскрывать существование заказов.

## Жизненный цикл заказа

```
awaiting_payment ──card pay / paypal capture──> payment_processing ──ok──> paid ──deliver*──> delivered (финал)
       │                                              └──declined/error──> awaiting_payment
       │                                                                    paid ──cancel†──> refund_processing
       │                                                                                        ├─ok──> cancelled
       │                                                                                        └─fail─> paid
       └──cancel†──> cancelled

* доставка — только после начала сборки
† отмена — только пока сборка не началась
```

**Сборка** — отдельный необратимый признак `assemblyStartedAt`, а не статус оплаты: сборку можно начать
и у неоплаченного заказа (`awaiting_payment`, `payment_processing`, `paid`). После её начала заказ нельзя
отменить ни оплаченным, ни неоплаченным — `409 assembly_started`; поле `cancellable` в заказе показывает,
открыто ли ещё окно отмены. Пока идёт возврат (`refund_processing`), начать сборку нельзя: отмену
приняли раньше. Если возврат не удался, заказ возвращается в `paid` и сборку снова можно начать.
Отметка «сборка начата» и отмена меняют одну строку заказа (`UPDATE … WHERE assembly_started_at IS NULL`
и `SELECT … FOR UPDATE` с проверкой), поэтому гонки между ними нет.

Любая отмена требует причину (`reason`), возвращает остатки на склад и ставит покупателю уведомление.
Причина сохраняется в заказе (`cancellationReason`, `cancelledBy`) и в возврате (`refunds.reason`),
передаётся провайдеру вместе с возвратом (карта — поле `reason`, PayPal — `note_to_payer`)
и попадает в текст уведомления.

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
  отмену можно повторить. Пока заказ в `refund_processing`, начало сборки, доставка и повторная отмена получают `409`.
- **Доставка** — `POST /orders/:id/deliver` (admin), только из `paid` и после начала сборки
  (`409 assembly_not_started`; в БД — `CHECK`, что доставленный заказ собран).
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
