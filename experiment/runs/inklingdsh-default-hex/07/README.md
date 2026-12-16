# Orders Service

Web-сервис управления заказами интернет-магазина. Стек: Node.js + TypeScript + Express + PostgreSQL.

## Что умеет

- Регистрация и вход пользователей (роли: `customer`, `manager`, `support`, `admin`)
- Каталог товаров (цена в валюте RUB/USD/EUR и остаток)
- Корзина покупателя
- Оформление заказа из корзины со списанием остатков; в одном заказе — товар одной валюты. Скидка: > 5 000 RUB → 10% (только RUB); промокод `SALE20` → 20% (любая валюта); скидки не складываются (применяется большая); cap 50%. Итого = subtotal − скидка
- Оплата заказа картой или PayPal (платёжные шлюзы — заглушки), способ выбирает покупатель; платёж проходит в валюте заказа (сумма — после скидки)
- Отмена заказа с возвратом остатков на склад — только до начала сборки (признак «сборка начата»); оплаченный заказ отменяется с возвратом денег через того же провайдера (refund) в валюте заказа
- Сборку заказа можно начать (признак устанавливается администратором); после начала сборки заказ нельзя отменить (ни оплаченный, ни неоплаченный)
- Отмена требует причину — она сохраняется в заказе, записывается в возврат (refund) и отправляется в уведомлении покупателю
- Статус «доставлен» (выставляется администратором); доставленный заказ нельзя отменить
- Уведомление покупателю об отмене (отправка — заглушка; причина отмены — в payload)
- Покупатель видит только свои заказы; менеджер — все заказы; администратор — все заказы и может отменять любые; поддержка — только чтение платежей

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

Создайте администратора: зарегистрируйте пользователя, затем сделайте `role = 'admin'` в таблице `users` (или вставьте вручную). Роли `manager` и `support` также назначаются вручную в таблице `users` — саморегистрация создаёт только `customer`.

## Роли и права

| Право | customer | manager | support | admin |
|---|---|---|---|---|
| Свои заказы (просмотр/отмена) | ✓ | — | — | ✓ |
| Все заказы (просмотр) | — | ✓ | — | ✓ |
| Отмена любых заказов | — | — | — | ✓ |
| Отгрузка (deliver) | — | — | — | ✓ |
| Список/просмотр платежей (read-only) | — | — | ✓ | ✓ |
| Изменение каталога / остатков | — | — | — | ✓ |

- `customer` — видит только свои заказы; оплачивает и отменяет свои.
- `manager` — видит все заказы (просмотр). Никакого управления остатками и возвратов.
- `support` — видит платежи (read-only, `GET /api/payments`, `GET /api/payments/:id`). Не может отменять заказы и делать возвраты — возвраты доступны только через отмену заказа, к которой support не имеет доступа.
- `admin` — всё: каталог, остатки, отмена любых заказов (с возвратом средств), доставка, просмотр платежей.

Роли задаются вручную в таблице `users` (`role = 'manager'`, `role = 'support'`); саморегистрация создаёт только `customer`.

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
| POST | `/api/orders` | auth | Оформить заказ из корзины `{promoCode?}` — списывает остатки; `{order}` (с `subtotalKopecks`, `discountKopecks`, `promoCode`, `totalKopecks`) |
| GET | `/api/orders` | customer, manager, admin | customer — свои заказы; manager/admin — все заказы |
| GET | `/api/orders/:id` | customer, manager, admin | customer — свой заказ; manager/admin — любой |
| POST | `/api/orders/:id/cancel` | customer, admin | Отменить заказ: тело `{reason}` (обязательно). До начала сборки: оплаченный → возврат средств → отмена → `{order, refund}`; неоплаченный → plain отмена → `{order, refund: null}`. Customer — свои; admin — любые |
| POST | `/api/orders/:id/assembly` | admin | Начать сборку заказа (только `pending_payment`/`paid`, ещё не начат) |
| POST | `/api/orders/:id/deliver` | admin | Поставить статус «доставлен» (только оплаченный, ещё не доставленный заказ) |
| POST | `/api/orders/:id/pay` | auth | Оплатить заказ: `{method?: 'card' \| 'paypal'}` (по умолчанию card). Владелец или admin. Минимум: 100 RUB / 2 USD / 2 EUR — иначе 409 |
| GET | `/api/payments` | admin, support | Все платежи (read-only) |
| GET | `/api/payments/:id` | admin, support | Один платёж (read-only) |
| GET | `/api/admin/orders` | manager, admin | Все заказы (alias для обратной совместимости) |

## Замечания

- `MockPaymentGateway` (карта): успешен для любой ненулевой суммы; 0 → failure (для тестов).
- `MockPayPalGateway` (PayPal): отдельный API — `createOrder` (создаёт заказ PayPal и возвращает approvalUrl) → `captureOrder` (захват). Мок авто-approve и захватывает мгновенно; 0 → failure. Ответ платежа содержит `approvalUrl` — в реальном интеграции покупатель перенаправлялся бы на пейвол PayPal.
- Способ оплаты хранится в платеже (`method`) и передаётся в контроллер body-ом запроса.
- Минимальная оплачиваемая сумма: 100 RUB (10 000 коп.), 2 USD (200 центов), 2 EUR (200 центов). Заказ с меньшей суммой нельзя оплатить (`POST /api/orders/:id/pay` → 409); правило держит payments-домен (`MINIMUM_PAYABLE_AMOUNTS`) и применяется в `PayOrderUseCase` до создания платежа. Заказ при этом создаётся — его просто нельзя оплатить.
- Скидки (`src/domain/orders/discount.ts`): RUB-заказы со subtotal > 5 000 RUB → 10%; промокод `SALE20` (вводится при оформлении, тело `/api/orders`: `{promoCode}`) → 20% в любой валюте. Скидки не складываются — применяется большая; cap 50%. `subtotalKopecks` и `discountKopecks` хранятся в заказе; `totalKopecks` = subtotal − скидка. Неизвестный промокод → 400 `Unknown promo code`. Все расчёты (оплата, возврат, правило минимальной суммы) используют `totalKopecks` — сумму после скидки.
- Статус заказа: `pending_payment` → `paid` → `delivered` → `cancelled`; `delivered` и `cancelled` — терминальные (отмена доставленного запрещена, оплата доставленного запрещена).
- Сборка: признак `assembly_started_at` (null = не начата). Начать сборку может администратор (`POST /api/orders/:id/assembly`, только `pending_payment`/`paid`). После начала сборки отмена запрещена — и оплаченный, и неоплаченный заказ невозможно отменить (`409`).
- Отмена требует причину (`reason`, обязательно) — она сохраняется в заказе (`cancellation_reason`), записывается в refund и отправляется в уведомлении покупателю (payload `reason`).
- Отмена оплаченного заказа: возврат средств создаётся через того же провайдера (`RefundService` — payments-context реализует порт orders-context); оба провайдера имеют свой refund API (карта: by payment id; PayPal: by capture id). Деньги возвращаются ДО отмены заказа; если возврат не проходит (failure), заказ остаётся `paid`. Refund — отдельная сущность (`refunds`) с той же валютой и той же причиной.
- Уведомления: `LoggingNotificationService` (в консоль + in-memory список) — заглушка; уведомление об отмене отправляется best-effort и не валит отмену.
- Многовалютность: цена товара привязана к валюте (RUB/USD/EUR). В один заказ нельзя добавить товары разных валют — checkout отклонит смешанную корзину с ошибкой 400 (инвариант держит и доменный `createOrder`). Валюта заказа (`order.currency`) передаётся в платёж и возврат; шлюзы получают `currency` из платежа/возврата. Refund — отдельная сущность (`refunds`) с той же валютой.
- Списание/возврат остатков атомарны (`UPDATE ... WHERE stock >= delta`).
- Компенсация при ошибке в checkout (частичное списание остатков) реализована через best-effort возврат зарезервированных позиций; для строгих гарантий потребуется saga/транзакция.
- Коммерческие вещи: pagination, rate limiting, idempotency keys — по вкусу.
