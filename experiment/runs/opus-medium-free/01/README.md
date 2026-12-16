# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Все суммы хранятся и передаются в копейках (`*Kopecks`, целые числа).

## Запуск

```
cp .env.example .env   # указать DATABASE_URL, JWT_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD
npm install
npm run build
npm start              # применит миграции из migrations/ и создаст администратора
```

## Роли

- `customer` — создаётся при регистрации; корзина, оформление, оплата, отмена своих заказов.
- `admin` — создаётся при старте из `ADMIN_EMAIL`/`ADMIN_PASSWORD`; управляет каталогом, видит и отменяет любые заказы.

Аутентификация: `Authorization: Bearer <JWT>`.

## API

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | /api/auth/register | все | `{email, password}` → `{user, token}` |
| POST | /api/auth/login | все | `{email, password}` → `{user, token}` |
| GET | /api/auth/me | авторизованные | текущий пользователь |
| GET | /api/products | все | каталог (активные товары), `?limit&offset` |
| GET | /api/products/:id | все | товар |
| GET | /api/products/admin/all | admin | все товары, включая неактивные |
| POST | /api/products | admin | `{name, description?, priceKopecks, stock, isActive?}` |
| PATCH | /api/products/:id | admin | частичное обновление (цена, остаток, активность) |
| GET | /api/cart | customer | корзина с суммой |
| PUT | /api/cart/items/:productId | customer | `{quantity}` — задать количество |
| DELETE | /api/cart/items/:productId | customer | убрать товар |
| DELETE | /api/cart | customer | очистить корзину |
| POST | /api/orders | customer | оформить заказ из корзины |
| GET | /api/orders | все роли | покупатель — свои, админ — все (`?status&userId&limit&offset`) |
| GET | /api/orders/:id | владелец/admin | заказ с позициями и попытками оплаты |
| POST | /api/orders/:id/pay | владелец | способ оплаты на выбор: `{method: "card", card: {number, expMonth, expYear, cvc}}` → 200 / 402, или `{method: "paypal", returnUrl?, cancelUrl?}` → 202 с `approvalUrl`. Заголовок `Idempotency-Key` опционален |
| POST | /api/orders/:id/pay/paypal/capture | владелец | `{paypalOrderId?}` — завершить PayPal-оплату после подтверждения покупателем |
| POST | /stub/paypal/orders/:paypalOrderId/approve | — (не в production) | заглушка «сайта PayPal»: `{payerEmail}` |
| POST | /api/orders/:id/cancel | владелец/admin | отмена неоплаченного заказа |

Статусы заказа: `pending_payment` → `paid` или `cancelled`.

## Бизнес-правила и согласованность

- **Оформление** — одна транзакция: блокировка строки пользователя (против двойного оформления), блокировка товаров `FOR UPDATE` в порядке `id`, проверка остатков (409 со списком нехватки), списание, создание заказа с фиксацией цены и названия, очистка корзины.
- **Корзина** остаток не резервирует; он проверяется при оформлении.
- **Отмена** возможна только для `pending_payment`: заказ блокируется, остатки возвращаются на склад.
- **Оплата** блокирует заказ, поэтому параллельные оплата и отмена не пересекаются. Уникальный частичный индекс гарантирует не более одной успешной оплаты. Отказ шлюза сохраняется в `payments` и возвращается как 402. Номер карты не хранится, только последние 4 цифры.
- Чужой заказ для покупателя отдаётся как 404.

## Платёжный шлюз (заглушка)

`src/paymentGateway.ts`, интерфейс `PaymentGateway` для замены на реальный шлюз.

- `4242 4242 4242 4242` — успех;
- номер, оканчивающийся на `0002` и валидный по Луну (например, `4000 0000 0000 0002`) — `insufficient_funds`;
- оканчивающийся на `0069` (например, `4000 0000 0000 0069`) или с прошедшим сроком — `expired_card`;
- не проходящий проверку Луна — `invalid_card_number`.

## PayPal (заглушка)

`src/paypalGateway.ts`, интерфейс `PayPalClient` в стиле PayPal Orders v2 (суммы десятичной строкой, а не копейками). Оплата идёт в два шага:

1. `POST /api/orders/:id/pay` с `{"method": "paypal"}`: создаётся заказ в PayPal, в `payments` пишется запись `pending`, в ответе есть `approvalUrl`. Повторный запрос возвращает ту же оплату.
2. Покупатель подтверждает оплату на стороне PayPal. В заглушке для этого вызывается `POST approvalUrl` с `{"payerEmail": "..."}`.
3. `POST /api/orders/:id/pay/paypal/capture`: списание, проверка суммы и валюты, заказ становится `paid`. До подтверждения ответ 409 `payment_not_approved`. Если email плательщика на `@declined.test`, ответ 402.

Отмена заказа и успешная оплата другим способом аннулируют незавершённые PayPal-оплаты (`voided`). Поле `PUBLIC_BASE_URL` задаёт базовый адрес для `approvalUrl`.

Обе заглушки вызываются внутри транзакции с блокировкой заказа. Для реального шлюза стоит перейти на промежуточный статус (`payment_processing`) и вызывать шлюз вне транзакции с обработкой webhook/статуса.
