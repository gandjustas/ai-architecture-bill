# Orders Service

Web-сервис управления заказами интернет-магазина. Стек: Node.js + TypeScript + Express + PostgreSQL.

## Что умеет

- Регистрация и вход пользователей (роли: `customer` и `admin`)
- Каталог товаров (цена в валюте RUB/USD/EUR и остаток)
- Корзина покупателя
- Оформление заказа из корзины со списанием остатков; в одном заказе — товар одной валюты
- Оплата заказа картой или PayPal (платёжные шлюзы — заглушки), способ выбирает покупатель; платёж проходит в валюте заказа
- Отмена заказа с возвратом остатков на склад; оплаченный заказ можно отменить — деньги возвращаются через того же провайдера (refund) в валюте заказа
- Статус «доставлен» (выставляется администратором); доставленный заказ нельзя отменить
- Уведомление покупателю об отмене (отправка — заглушка)
- Покупатель видит свои заказы, администратор — все

Цены хранятся в младших единицах валюты (`bigint`: копейки для RUB, центы для USD/EUR).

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

Все таблицы в `sql/schema.sql`. Цены — `bigint` (копейки/центы), остатки — `integer`, валюта — текст (`RUB`/`USD`/`EUR`, колонки `currency` во всех денежных сущностях: product, order, order_items, payment, refund).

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
| POST | `/api/products` | admin | Создать товар `{name, description?, priceKopecks, currency? ('RUB'|'USD'|'EUR', по умолчанию 'RUB'), stock?}` |
| POST | `/api/products/:id/stock` | admin | Изменить остаток `{delta}` (положительный/отрицательный) |
| GET | `/api/cart` | auth | Корзина текущего пользователя `{items, currency?, totalKopecks?}` (итог — только при одной валюте в корзине) |
| POST | `/api/cart` | auth | Добавить в корзину `{productId, quantity}` |
| DELETE | `/api/cart/:productId` | auth | Удалить позицию из корзины |
| POST | `/api/orders` | auth | Оформить заказ из корзины (списывает остатки) |
| GET | `/api/orders` | auth | Заказы текущего пользователя |
| GET | `/api/orders/:id` | auth | Один заказ (владелец или admin) |
| POST | `/api/orders/:id/cancel` | auth | Отменить заказ (отмена оплаченного создаёт возврат средств) → `{order, refund}` |
| POST | `/api/orders/:id/deliver` | admin | Поставить статус «доставлен» (только оплаченный, ещё не доставленный заказ) |
| POST | `/api/orders/:id/pay` | auth | Оплатить заказ: `{method?: 'card' \| 'paypal'}` (по умолчанию card) |
| GET | `/api/admin/orders` | admin | Все заказы |

## Замечания

- `MockPaymentGateway` (карта): успешен для любой ненулевой суммы; 0 → failure (для тестов).
- `MockPayPalGateway` (PayPal): отдельный API — `createOrder` (создаёт заказ PayPal и возвращает approvalUrl) → `captureOrder` (захват). Мок авто-approve и захватывает мгновенно; 0 → failure. Ответ платежа содержит `approvalUrl` — в реальном интеграции покупатель перенаправлялся бы на пейвол PayPal.
- Способ оплаты хранится в платеже (`method`) и передаётся в контроллер body-ом запроса.
- Статус заказа: `pending_payment` → `paid` → `delivered`; `delivered` и `cancelled` — терминальные (отмена доставленного запрещена, оплата доставленного запрещена).
- Отмена оплаченного заказа: возврат средств создаётся через того же провайдера (`RefundService` — payments-context реализует порт orders-context); оба провайдера имеют свой refund API (карта: by payment id; PayPal: by capture id). Деньги возвращаются ДО отмены заказа; если возврат не проходит (failure), заказ остаётся `paid`. Refund — отдельная сущность (`refunds`).
- Уведомления: `LoggingNotificationService` (в консоль + in-memory список) — заглушка; уведомление об отмене отправляется best-effort и не валит отмену.
- Многовалютность: цена товара привязана к валюте (RUB/USD/EUR). В один заказ нельзя добавить товары разных валют — checkout отклонит смешанную корзину с ошибкой 400 (инвариант держит и доменный `createOrder`). Валюта заказа (`order.currency`) передаётся в платёж и возврат; шлюзы получают `currency` из платежа/возврата. Refund — отдельная сущность (`refunds`) с той же валютой.
- Списание/возврат остатков атомарны (`UPDATE ... WHERE stock >= delta`).
- Компенсация при ошибке в checkout (частичное списание остатков) реализована через best-effort возврат зарезервированных позиций; для строгих гарантий потребуется saga/транзакция.
- Коммерческие вещи: pagination, rate limiting, idempotency keys — по вкусу.
