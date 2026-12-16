# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Цены хранятся в копейках (целые `price_kopecks`).

## Запуск

```bash
npm install
npm run build
npm start          # http://127.0.0.1:$PORT
```

Переменные окружения:

- `DATABASE_URL` — строка подключения к PostgreSQL (обязательно);
- `PORT` — порт сервера (по умолчанию 4802);
- `JWT_SECRET` — секрет для подписи токенов (по умолчанию `dev-secret-change-me`, в проде обязательно переопределить);
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` — для `npm run seed-admin`.

Миграции выполняются автоматически при старте приложения и по команде `npm run migrate`.

## Создание администратора

Саморегистрация создаёт только покупателя. Администратора создают скриптом:

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=change-me-123 npm run seed-admin
```

## API

Все ответы — JSON. Токен передаётся в заголовке `Authorization: Bearer <token>`.

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/health` | публично | проверка живости |
| POST | `/auth/register` | публично | регистрация покупателя `{email, password, name?}` → `{token, user}` |
| POST | `/auth/login` | публично | вход `{email, password}` → `{token, user}` |
| GET | `/auth/me` | авторизован | текущий пользователь |
| GET | `/products?search=` | публично | каталог (`search` — поиск по названию) |
| GET | `/products/:id` | публично | товар |
| POST | `/products` | admin | создать товар `{name, description?, price_kopecks, stock, currency?}` |
| PATCH | `/products/:id` | admin | обновить товар |
| DELETE | `/products/:id` | admin | удалить (невозможно, если есть заказы) |
| GET | `/cart` | покупатель | корзина со суммой и валютой |
| POST | `/cart` | покупатель | добавить `{product_id, quantity}` (суммарно ≤ остатка) |
| PATCH | `/cart/:productId` | покупатель | установить `{quantity}` (0 — удалить) |
| DELETE | `/cart/:productId` | покупатель | удалить позицию |
| POST | `/orders/checkout` | покупатель | оформить заказ из корзины (списание остатков, очистка корзины) |
| GET | `/orders` | авторизован | покупатель — свои; администратор — все |
| GET | `/orders/:id` | владелец / admin | заказ с позициями и платежом |
| POST | `/orders/:id/pay` | владелец | оплата заказа (заглушка), способ выбирает покупатель: `{method: "card", card_number}` или `{method: "paypal"}` |
| POST | `/orders/:id/deliver` | admin | отметить доставленным (только оплаченный заказ) |
| POST | `/orders/:id/cancel` | владелец | отмена заказа, не доставленного (возврат остатков; для оплаченного — возврат средств) |

## Валюты

У цен товара и у заказа есть валюта: RUB, USD, EUR (по умолчанию RUB). В одном заказе нельзя смешивать товары разных валют: проверка выполняется и на добавлении в корзину, и в checkout (400). Заказ наследует валюту корзины. Оплата и возврат проходят в валюте заказа: карта — payments.currency, PayPal — currency_code той же валюты; возврат — efunds.currency.

## Оплата

Способ оплаты выбирает покупатель полем `method` в теле запроса (обязательно): `card` или `paypal`. Тело `/orders/:id/pay`:

- Карта: `{method: "card", card_number}`
- PayPal: `{method: "paypal"}`

### Карта (заглушка, `src/payments.ts`)

- номер карты: 13–19 цифр (пробелы и дефисы отбрасываются);
- карта, оканчивающаяся на `0002`, всегда отклоняется ответом `402`.

### PayPal (заглушка, `src/paypal.ts`)

- имитирует настоящий API PayPal v2: два шага — создание заказа (`POST /v2/checkout/orders`) и захват платежа (`POST /v2/checkout/orders/{id}/capture`);
- успешный захват фиксирует `payments` (method=paypal, status=completed, provider_order_id) и переводит заказ в статус `paid`;
- email плательщика (email покупателя), содержащий `declined`, приводит к отказу захвата (`402`) — для тестов отказа;
- нулевая или отрицательная сумма заказа — отклонение создания заказа (`400`).

Независимо от способа оплаты успешная оплата переводит заказ в статус `paid`.

## Оформление заказа

`POST /orders/checkout` выполняется в одной транзакции:

1. Блокируются строки товаров (`FOR UPDATE`).
2. Проверяется остаток и списывается количество (`UPDATE ... WHERE stock >= qty`).
3. Создаётся заказ (`pending`) и позиции с зафиксированной ценой.
4. Очищается корзина.

При нехватке остатка — `400` и ничего не меняется.

## Доставка и отмена заказа

Статусы заказа: `pending` → `paid` → `delivered`; `cancelled` — из `pending` или `paid`.

**Доставка** — только администратор: `POST /orders/:id/deliver`. Доставить можно только оплаченный заказ (`paid`); повторно или доставленный/отменённый/незаплаченный — `409`. После доставки заказ отменить нельзя.

**Отмена** (`POST /orders/:id/cancel`) — только владелец, нельзя доставленный и уже отменённый (`409`):

- неоплаченный (`pending`): остаток возвращается на склад, заказ `cancelled`, покупателю отправляется уведомление;
- оплаченный (`paid`): создаётся возврат через того же провайдера, которым платили — карта (заглушка, `src/payments.ts`) или PayPal (заглушка, `src/paypal.ts`, `provider_refund_id`); остаток возвращается на склад, заказ `cancelled`, покупателю отправляется уведомление с суммой возврата.

Возвраты пишутся в таблицу `refunds`, уведомления — в `notifications` (отправка — заглушка).

## Тесты

```bash
npm test
```

26 тест (node:test + fetch по реальному HTTP-серверу на порту 0). Тестовая БД: `TEST_DATABASE_URL`, иначе `DATABASE_URL` с именем БД `*_test`. Перед каждым тестом таблицы очищаются.

## Структура

```
src/
  app.ts           сборка express-приложения
  server.ts        запуск сервера
  schema.ts        миграции (CREATE TABLE IF NOT EXISTS)
  migrate.ts       CLI-запуск миграций
  seed-admin.ts    создание администратора
  config.ts        конфигурация из окружения
  db.ts            пул подключений pg
  errors.ts        HttpError и хелперы
  payments.ts      заглушка карточного платёжного шлюза
  paypal.ts        заглушка PayPal API
  currencies.ts    список поддерживаемых валют
  notifications.ts заглушка отправки уведомлений
  middleware/auth.ts  JWT-аутентификация и requireAdmin
  routes/auth.ts   регистрация/логин/me
  routes/products.ts  каталог (admin-управление)
  routes/cart.ts   корзина
  routes/orders.ts заказы: checkout / list / pay / deliver / cancel
test/
  api.test.ts      интеграционные тесты
```
