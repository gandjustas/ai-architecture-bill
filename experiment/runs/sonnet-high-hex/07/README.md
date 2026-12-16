# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Архитектура - гексагональная (ports and adapters).
Все цены и суммы хранятся и передаются целым числом **минимальных единиц валюты** (копейки, центы; поля `...Kopecks`).
Поддерживаются валюты `RUB`, `USD`, `EUR` (`shared/kernel/money.ts`).

## Роли и права

| Роль | Что может |
|---|---|
| `customer` (покупатель) | видит и отменяет только **свои** заказы, платит за свои заказы, видит свои платежи |
| `manager` (менеджер) | видит **все** заказы (`orders:view-all`), отмечает начало сборки (`orders:start-assembly`); чужие заказы не отменяет |
| `support` (поддержка) | видит **все платежи** (`payments:view-all`); возврат сделать не может (см. ниже) |
| `admin` (администратор) | видит все заказы и платежи, **отменяет любые заказы** (`orders:cancel-any`), отмечает доставку, создаёт сотрудников, управляет каталогом |

Права описаны в одном месте - `shared/kernel/principal.ts` (`ROLE_PERMISSIONS`, `can`, `assertCan`) - и проверяются
в use cases каждого контекста, а не в контроллерах (HTTP-слой только требует аутентификацию).
Публичная регистрация создаёт только покупателя; менеджера, поддержку и администратора создаёт администратор:
`POST /auth/staff {email,name,password,role}` (первый администратор - через `ADMIN_EMAIL` / `ADMIN_PASSWORD`).

**Возврат денег поддержкой невозможен:** возврат запускается только отменой оплаченного заказа (`orders.order-refund-requested`),
а отмену могут выполнить лишь владелец заказа и администратор. Отдельного пути «сделать возврат» у payments нет,
поэтому поддержка (как и менеджер) получает 403 при попытке отменить чужой заказ.

## Возможности

- регистрация и вход (токен `Authorization: Bearer ...`), роли `customer`, `manager`, `support`, `admin`;
- каталог товаров с ценой и остатком (чтение публично, изменение - только администратор);
- корзина покупателя;
- оформление заказа из корзины со списанием остатков (одна транзакция);
- оплата картой через платёжный шлюз-заглушку;
- отмена неоплаченного заказа с возвратом остатков;
- покупатель видит свои заказы, администратор - все.

## Запуск

```
npm install
cp .env.example .env        # задать DATABASE_URL, AUTH_SECRET (и при желании ADMIN_EMAIL / ADMIN_PASSWORD)
npm run migrate             # применить db/schema.sql
npm run dev                 # или: npm run build && npm start
npm run check:arch          # проверка архитектурных границ по импортам
```

Переменные окружения нужно экспортировать в процесс (сервис сам `.env` не читает; например `node --env-file=.env dist/main.js`).
Если заданы `ADMIN_EMAIL` и `ADMIN_PASSWORD`, при старте создаётся администратор.
Публичная регистрация всегда создаёт покупателя.

## HTTP API

| Метод и путь | Доступ | Описание |
|---|---|---|
| `POST /auth/register` `{email,name,password}` | все | регистрация покупателя |
| `POST /auth/login` `{email,password}` | все | вход, ответ `{token,user}` |
| `GET /auth/me` | авторизованные | текущий пользователь |
| `POST /auth/staff` `{email,name,password,role}` | admin | создать сотрудника (`manager` / `support` / `admin`) |
| `GET /products`, `GET /products/:id` | все | каталог |
| `POST /products` `{name,description?,priceKopecks,currency,stock}` | admin | создать товар (`currency`: RUB / USD / EUR, после создания не меняется) |
| `PATCH /products/:id` `{name?,description?,priceKopecks?,stock?}` | admin | изменить товар |
| `GET /cart` | авторизованные | корзина с ценами и итогом |
| `POST /cart/items` `{productId,quantity}` | авторизованные | добавить в корзину |
| `PUT /cart/items/:productId` `{quantity}` | авторизованные | задать количество (0 - удалить) |
| `DELETE /cart/items/:productId` | авторизованные | убрать позицию |
| `POST /orders` `{promoCode?}` | авторизованные | оформить заказ из корзины со скидкой, списать остатки |
| `GET /orders`, `GET /orders/:id` | владелец / manager / admin | свои заказы; manager и admin - все |
| `POST /orders/:id/cancel` `{reason}` | владелец / admin | отменить заказ с обязательной причиной; пока сборка не началась: неоплаченный - сразу, оплаченный - с возвратом денег; после начала сборки, после доставки - нельзя (409); чужой заказ - только admin |
| `POST /orders/:id/start-assembly` | manager / admin | отметить начало сборки (после этого отмена невозможна) |
| `POST /orders/:id/deliver` | admin | отметить оплаченный заказ доставленным |
| `POST /payments` `{orderId, method:"card", card:{number,expMonth,expYear,cvc}}` | владелец заказа | оплата картой; отказ - HTTP 402 |
| `POST /payments` `{orderId, method:"paypal", paypal:{payerEmail}}` | владелец заказа | оплата через PayPal; отказ - HTTP 402 |
| `GET /payments?orderId=` | авторизованные | свои платежи; support и admin - все |
| `GET /payments/:id` | владелец / support / admin | платёж |

Тестовые карты заглушки: `4242424242424242` - успех, `4000000000000002` - отказ банка,
`4000000000009995` - недостаточно средств, `4000000000000119` - сбой шлюза.
Номер карты проверяется по Луну и нигде не сохраняется (в БД только подпись `**** 4242`).
Тестовые плательщики PayPal: `declined@paypal.test` - отказ, `error@paypal.test` - сбой API, остальные email успешны
(в БД хранится только маскированный email, например `j***@example.com`).

Способ оплаты выбирает покупатель полем `method` (`card` | `paypal`). Платёж содержит `method` и `payerReference`.
Схема `payments` изменилась (вместо `card_last4` - `method` и `payer_reference`): для уже созданной БД таблицу нужно пересоздать.

**Как устроены способы оплаты.** Use case `PayOrder` знает только порт `PaymentProcessor` (`method` + `process()`).
`StubCardGateway` и `PayPalProcessor` - адаптеры этого порта; PayPal-специфика (двухшаговый create order -> capture, суммы строкой
`"12.34"`, форматы ответов) целиком в `payments/infrastructure/paypal/`. Новый способ оплаты = значение в `PaymentMethod`,
value object в домене, новый процессор и регистрация в `main.ts`; контексты orders и остальные use cases не меняются.

Статусы заказа: `PENDING_PAYMENT` -> `PAYMENT_IN_PROGRESS` -> `PAID` -> `DELIVERED`; отмена ведёт в `CANCELLED`.
Пока идёт оплата, отменить заказ нельзя; при отказе платежа заказ возвращается в `PENDING_PAYMENT`.
После доставки (`DELIVERED`) отмена невозможна.

### Скидки и стоимость заказа

Расчёт - чистая функция `calculatePrice` в `orders/domain/pricing.ts`, вызывается из `Order.place()` при оформлении:

- сумма заказа **строго больше 5000 RUB** (до скидки) - скидка **10%**; для USD и EUR порог - эквивалент **100** (тот же курс,
  что в правиле минимальной суммы: 100 RUB = 2 USD/EUR) - это допущение, курс в системе не хранится;
- промокод **SALE20** - скидка **20%**; покупатель вводит его при оформлении: `POST /orders {"promoCode":"SALE20"}`
  (регистр и пробелы по краям не важны; неизвестный код - 400, заказ не создаётся);
- скидки **не складываются**, применяется большая (`discountRule`: `VOLUME` или `PROMO_CODE`);
- скидка не больше **50%** суммы (ограничитель `MAX_DISCOUNT_PERCENT`);
- скидка округляется вниз до копейки (центa).

В заказе (`OrderView`): `subtotalKopecks` (сумма позиций), `discountPercent`, `discountKopecks`, `promoCode`, `discountRule`,
`totalKopecks` = сумма после скидки. Скидка фиксируется при оформлении и потом не пересчитывается.
**Итог после скидки - единственная сумма заказа для остальных частей:** `OrdersApi.beginPayment` отдаёт её в payments
(платёж проводится на сумму после скидки), возврат равен фактически оплаченной сумме, событие `orders.order-refund-requested`
несёт её же, а правило минимальной суммы проверяет именно её.

### Минимальная сумма оплаты

Заказ нельзя оплатить, если его сумма (после скидки) меньше минимума для валюты заказа: **100 RUB, 2 USD, 2 EUR**
(`orders/domain/paymentRules.ts`). Правило - инвариант агрегата `Order`: его проверяет `Order.startPayment()`
при `POST /payments`, до смены статуса. Ответ - 409 `ORDER_BELOW_MINIMUM_AMOUNT`, платёж не создаётся,
карта/PayPal не вызываются, заказ остаётся `PENDING_PAYMENT` (его можно отменить или собрать заново).
Оформить такой заказ из корзины можно; в `OrderView` есть `minimumPayableKopecks` для подсказки клиенту.
Граница включительная: заказ ровно на 100.00 RUB оплатить можно.

### Валюты

- У каждого товара есть валюта цены (`currency`), задаётся при создании и не меняется.
- В одном заказе нельзя смешивать валюты: корзина отклоняет товар в другой валюте (409 `CURRENCY_MISMATCH`),
  а доменный инвариант `Order.place` проверяет это ещё раз при оформлении (на случай гонки с изменением каталога).
  Чтобы купить товар в другой валюте, нужно оформить или очистить корзину. Валюта заказа = валюта его позиций.
- Платёж и возврат проводятся строго в валюте заказа: `OrdersApi.beginPayment` отдаёт `{amountKopecks, currency}`,
  покупатель сумму и валюту не задаёт. `currency` есть в платеже, возврате, `ProcessPaymentRequest` / `ProcessRefundRequest`
  и во всех событиях с суммами. PayPal-адаптер передаёт её как `currency_code`.
- Конвертации валют нет. Преобразование сумм в строку PayPal (`"12.34"`) верно для валют с 2 знаками после запятой;
  для валют с другим числом знаков (JPY, KWD) потребуется таблица точности.

### Сборка и правила отмены

- Признак «сборка начата» (`assemblyStartedAt`) выставляет менеджер или администратор: `POST /orders/:id/start-assembly`.
  Это флаг, а не статус заказа, поэтому он применим и к оплаченному, и к ожидающему оплаты заказу
  (не к отменённому, доставленному и к заказу в процессе оплаты/возврата). Снять его нельзя.
- Отмена возможна, **только пока сборка не началась**: и для оплаченного заказа (с возвратом), и для неоплаченного
  (409 `ORDER_ASSEMBLY_STARTED` после начала сборки). После доставки отмена тоже невозможна.
  Начало сборки и отмена сериализуются блокировкой строки заказа (`FOR UPDATE`): если они придут одновременно, выиграет одна.
- **Причина отмены обязательна** (`{"reason": "..."}`, до 500 символов) - её указывает отменяющий (владелец или администратор).
  Она сохраняется в заказе (`cancellationReason`), попадает в событие `orders.order-refund-requested`, в запись возврата (`refunds.reason`),
  в запрос к провайдеру (PayPal: `note_to_payer`, не больше 255 символов) и в уведомление покупателю.
  Если провайдер отклонил возврат, заказ остаётся оплаченным, причина сбрасывается.

### Отмена оплаченного заказа и возврат денег

1. `POST /orders/:id/cancel` для оплаченного заказа (сборка не началась) переводит его в `REFUND_IN_PROGRESS` и публикует событие
   `orders.order-refund-requested` (с причиной).
2. Контекст payments (`RefundOrderPayment`) находит успешный платёж и делает возврат **тем же провайдером, которым платили**:
   у каждого `PaymentProcessor` есть `refund()` (карта - заглушка шлюза; PayPal - `refundCapture` по `capture_id`, суммой-строкой).
   Создаётся запись `refunds`, платёж получает статус `REFUNDED`, публикуется `payments.refund-succeeded` / `payments.refund-failed`.
3. Orders реагирует на результат: при успехе заказ становится `CANCELLED`, остатки возвращаются на склад, публикуется
   `orders.order-cancelled`; при отказе провайдера заказ остаётся `PAID`, а запрос отмены получает 409 `REFUND_FAILED`.
4. Контекст **notifications** (отдельный, подписан на `orders.order-cancelled`) получает email и имя покупателя через
   публичный контракт users (`UsersApi`) и отправляет уведомление через порт `NotificationSender` (заглушка пишет в консоль).
   Сбой уведомления логируется и не откатывает отмену.

Схема БД расширена (`currency` в products/orders/payments/refunds, `orders.delivered_at`, статусы заказа и платежа,
таблица `refunds`): для созданной ранее БД её нужно пересоздать.

## Архитектура

```
src/
  shared/
    kernel/          общие порты (Clock, IdGenerator, EventBus, TransactionManager), ошибки, Principal - без внешних библиотек
    infrastructure/  PgDatabase (пул + транзакции), InMemoryEventBus, Uuid/Clock
    http/            authenticate / requireRole / errorHandler / валидация тела запроса
  <context>/         users | catalog | orders | payments
    domain/          сущности и правила (чистый TypeScript, без express, pg и пакетов)
    application/     use cases + порты (интерфейсы репозиториев и внешних сервисов)
    infrastructure/  адаптеры: Pg*Repository, шлюзы к другим контекстам, HTTP-роутеры
    public-api.ts / public-events.ts   то, что контекст публикует наружу
  app.ts             сборка Express из роутеров
  main.ts            composition root: единственное место, где всё соединяется
```

Как выполнены требования:

1. **Hexagonal.** Слой `domain` и `application` зависят только от своих интерфейсов (порты). Реализации (PostgreSQL, scrypt, HMAC-токены, заглушка шлюза, HTTP) - адаптеры в `infrastructure/`.
2. **Независимость домена.** `domain/` и `application/` не импортируют ни `express`, ни `pg`, ни другие пакеты, ни `infrastructure/`. Допустим только `shared/kernel`.
3. **Ограниченные контексты** - независимые папки `users`, `catalog`, `orders`, `payments`, `notifications`; у каждой своя модель и свои таблицы без внешних ключей между контекстами.
4. **Связь контекстов - только через явные контракты:**
   - `orders -> catalog`: порт `CatalogGateway` (в orders), адаптер `CatalogGatewayAdapter` вызывает `catalog/public-api.ts` (`CatalogApi`);
   - `payments -> orders`: порт `OrderPaymentPort` (в payments), адаптер `OrderPaymentAdapter` вызывает `orders/public-api.ts` (`OrdersApi.beginPayment`);
   - `orders <- payments`: события `payments.payment-succeeded` / `payment-failed` / `refund-succeeded` / `refund-failed` (`payments/public-events.ts`), orders обновляет статус заказа;
   - `payments <- orders`: событие `orders.order-refund-requested` (`orders/public-events.ts`);
   - `notifications <- orders`: событие `orders.order-cancelled`; `notifications -> users`: порт `ContactDirectory`, адаптер вызывает `users/public-api.ts`;
   - аутентификация: порт `Authenticator` из `shared/kernel`, реализует users (`AuthenticateToken`).
5. **Репозиторий - интерфейс** в `application/ports.ts`, реализация `Pg*Repository` в `infrastructure/`.
6. **Use cases отделены от HTTP:** классы в `application/` ничего не знают про `req/res`.
7. **Контроллеры не ходят в БД:** роутеры в `infrastructure/http/` получают только use cases.
   Эти правила проверяет `npm run check:arch`.

### Транзакции и согласованность

- `PgDatabase` реализует порт `TransactionManager` на `AsyncLocalStorage`: репозитории разных контекстов
  автоматически участвуют в одной транзакции, не передавая клиента друг другу.
- Оформление заказа (`Checkout`): блокировка строк товаров `FOR UPDATE` (в порядке `id`, без взаимных блокировок),
  списание остатков, создание заказа и очистка корзины - всё или ничего. Цена в заказе фиксируется в момент списания.
- Отмена (`CancelOrder`): блокировка заказа, смена статуса и возврат остатков - одна транзакция.
- Оплата: `beginPayment` блокирует заказ и переводит его в `PAYMENT_IN_PROGRESS` (гонка «оплата / отмена» исключена),
  вызов шлюза выполняется вне транзакции БД, результат доходит до orders событием.

### Упрощения

- Шина событий - в процессе (`InMemoryEventBus`), синхронная. Для продакшена её нужно заменить на брокер с outbox:
  сейчас, если процесс упадёт между списанием у шлюза и обработкой события, заказ останется в `PAYMENT_IN_PROGRESS`.
- Идемпотентность платежей, возвраты, лимиты запросов и миграции с версионированием не реализованы.
