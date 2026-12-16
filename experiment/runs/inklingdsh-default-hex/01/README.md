# Orders Service

Web-сервис управления заказами интернет-магазина. Стек: Node.js + TypeScript + Express + PostgreSQL.

## Что умеет

- Регистрация и вход пользователей (роли: `customer` и `admin`)
- Каталог товаров (цена и остаток)
- Корзина покупателя
- Оформление заказа из корзины со списанием остатков
- Оплата заказа картой или PayPal (платёжные шлюзы — заглушки), способ выбирает покупатель
- Отмена ещё не оплаченного заказа с возвратом остатков на склад
- Покупатель видит свои заказы, администратор — все

Цены хранятся в копейках (`bigint`, integer cents).

## Архитектура

Гексагональная архитектура (ports & adapters).

```
src/
  domain/                 — сущности и порты-репозитории (без зависимостей от Express/PG)
    users/  catalog/  orders/  payments/  shared/
  application/            — use cases (одно на действие) и прикладные порты
    users/  catalog/  orders/  payments/
  infrastructure/         — адаптеры: PostgreSQL, HTTP, auth, event bus, payment gateway
    persistence/          — Postgres-репозитории (реализация интерфейсов из domain)
    http/                 — Express-контроллеры, роуты, middleware
    auth/                 — scrypt-хэш паролей, HMAC-токены
    events/               — in-process event bus
    payment/              — заглушки платёжных шлюзов (card, PayPal)
  app.ts                  — composition root (сборка всех зависимостей)
  config.ts               — конфигурация из окружения
  index.ts                — точка входа
```

Правила изоляции контекстов:

- **Контексты общаются только через явно объявленные интерфейсы или события.**
  - Orders → Catalog: order-context объявляет два порта (`StockManager`, `CatalogQueries`), реализация живёт в catalog-context (`CatalogStockService`, `CatalogQueriesService`).
  - Payments → Orders: payments публикует доменное событие `order_paid`, подписывается orders-context (mark order paid).
- **Репозиторий — это интерфейс** (`domain/*/repository.ts`), реализация — в `infrastructure/persistence/`.
- **Use cases отделены от HTTP-контроллеров**; контроллеры только маппят HTTP → use case → HTTP.

## Модель данных

Все таблицы в `sql/schema.sql`. Цены — `bigint` (копейки), остатки — `integer`.

## Запуск

```bash
cp .env.example .env       # заполнить DATABASE_URL
psql "$DATABASE_URL" -f sql/schema.sql
npm install
npm run build
npm start
```

Создайте администратора: зарегистрируйте пользователя, затем сделайте `role = 'admin'` в таблице `users` (или вставьте вручную).

## API

Все запросы с телом JSON. `/api/auth/*` — без токена, остальные — с `Authorization: Bearer <token>`.

| Метод | Путь | Роль | Описание |
|---|---|---|---|
| POST | `/api/auth/register` | — | Регистрация `{email, password}` |
| POST | `/api/auth/login` | — | Вход `{email, password}` → `{user, token}` |
| GET | `/api/products` | — | Список товаров |
| POST | `/api/products` | admin | Создать товар `{name, description?, priceKopecks, stock?}` |
| POST | `/api/products/:id/stock` | admin | Изменить остаток `{delta}` (положительный/отрицательный) |
| GET | `/api/cart` | auth | Корзина текущего пользователя |
| POST | `/api/cart` | auth | Добавить в корзину `{productId, quantity}` |
| DELETE | `/api/cart/:productId` | auth | Удалить позицию из корзины |
| POST | `/api/orders` | auth | Оформить заказ из корзины (списывает остатки) |
| GET | `/api/orders` | auth | Заказы текущего пользователя |
| GET | `/api/orders/:id` | auth | Один заказ (владелец или admin) |
| POST | `/api/orders/:id/cancel` | auth | Отменить заказ (только если ещё не оплачен) |
| POST | `/api/orders/:id/pay` | auth | Оплатить заказ: `{method?: 'card' \| 'paypal'}` (по умолчанию card) |
| GET | `/api/admin/orders` | admin | Все заказы |

## Замечания

- `MockPaymentGateway` (карта): успешен для любой ненулевой суммы; 0 → failure (для тестов).
- `MockPayPalGateway` (PayPal): отдельный API — `createOrder` (создаёт заказ PayPal и возвращает approvalUrl) → `captureOrder` (захват). Мок авто-approve и захватывает мгновенно; 0 → failure. Ответ платежа содержит `approvalUrl` — в реальном интеграции покупатель перенаправлялся бы на пейвол PayPal.
- Способ оплаты хранится в платеже (`method`) и передаётся в контроллер body-ом запроса.
- Списание/возврат остатков атомарны (`UPDATE ... WHERE stock >= delta`).
- Компенсация при ошибке в checkout (частичное списание остатков) реализована через best-effort возврат зарезервированных позиций; для строгих гарантий потребуется saga/транзакция.
- Коммерческие вещи: pagination, rate limiting, idempotency keys — по вкусу.
