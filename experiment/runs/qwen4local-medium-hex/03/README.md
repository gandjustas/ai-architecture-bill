# Сервис управления заказами интернет-магазина

Учебный веб-сервис на **Node.js + TypeScript + Express + PostgreSQL**, построенный по
принципам **гексагональной архитектуры (ports & adapters)**.

## Возможности

- Регистрация и вход пользователей, роли: `customer` (покупатель) и `admin` (администратор).
- Каталог товаров: цена (в копейках) и остаток на складе; валюта цены — RUB, USD или EUR.
- Мультитвалютность: в одном заказе нельзя смешивать товары в разных валютах;
  платёж и возврат проходят в валюте заказа.
- Корзина покупателя.
- Оформление заказа из корзины со списанием остатков.
- Оплата заказа через платёжный шлюз (заглушка): картой или через PayPal — способ выбирает покупатель.
- Отмена заказа: неоплаченный — с возвратом остатков; оплаченный — с возвратом денег
  через того же провайдера, которым платили (карта/PayPal), и уведомлением покупателю (отправка — заглушка).
- Доставленный заказ отменить нельзя (статус «доставлен» выставляет администратор).
- Покупатель видит свои заказы, администратор — все.

## Запуск

```bash
# 1. Поднять PostgreSQL
docker compose up -d

# 2. Установить зависимости и настроить окружение
npm install
cp .env.example .env   # при необходимости отредактируйте DATABASE_URL и TOKEN_SECRET

# 3. Применить миграции и наполнить демо-данными (создаст администратора и товары)
npm run migrate
npm run seed

# 4. Запустить сервис
npm run dev        # или npm run build && npm start
```

Администратор по умолчанию: `admin@shop.local` / `admin-password-123`
(переопределяется через `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`).

Тестовые данные заглушек шлюзов:
- карточный: карта `4000000000000002` — платёж отклоняется, любая другая 16-значная — успешный платёж;
- PayPal: аккаунт `decline@paypal.test` — платёж отклоняется, любой другой валидный email — успешный платёж.

При отмене оплаченного заказа возврат проходит через того же провайдера, которым платили:
карточный шлюз — `refund` по идентификатору операции, PayPal — `refundPayment` по id платежа.
Уведомление покупателю отправляет заглушка `StubNotificationSender` (пишет в консоль и in-memory outbox).

## Жизненный цикл заказа

```
pending_payment ──оплата──▶ paid ──доставка (admin)──▶ delivered
       │                    │
       └──── отмена ────────┘──▶ cancelled   (delivered отмене не подлежит)
```

При отмене оплаченного заказа: возврат денег через провайдера → возврат остатков на склад
→ уведомление покупателю → событие `orders.order_cancelled`.

## Архитектура

```
src/
├── shared/                  # общий kernel: ошибки, деньги (копейки), события, id
├── contexts/                #bounded-контексты (домен не зависит ни от чего внешнего)
│   ├── users/
│   │   ├── domain/          #   User, Role
│   │   └── application/     #   ports (репозиторий, хэшер, токены), use cases
│   ├── catalog/
│   │   ├── domain/          #   Product (цена в копейках, остаток)
│   │   └── application/     #   ports, use cases
│   ├── orders/
│   │   ├── domain/          #   Order, Cart, OrderStatus
│   │   └── application/     #   ports (включая порты к каталогу и оплате), use cases
│   └── payments/
│       ├── domain/          #   Payment
│       └── application/     #   ports (репозиторий, внешний шлюз), use case
├── infrastructure/          # адаптеры: всё «внешнее»
│   ├── db/                  #   пул pg, миграции
│   ├── postgres/            #   реализации репозиториев
│   ├── auth/                #   scrypt-хэшер паролей, HMAC-токены (Node crypto)
│   ├── payments/            #   заглушка платёжного шлюза
│   ├── adapters/            #   мосты между контекстами (orders -> catalog, orders -> payments)
│   └── express/             #   app, маршруты, middleware, контроллеры
├── composition.ts           # composition root: сборка всех зависимостей
└── main.ts                  # точка входа
```

### Соблюдение требований

1. **Гексагональная архитектура**: домен → application (ports) → infrastructure (adapters).
   Зависимости направлены внутрь: домен ничего не знает об Express/PostgreSQL/библиотеках.
2. **Домен без зависимостей**: `contexts/*/domain` импортируют только `shared/` (чистый TypeScript).
3. **Изоляция контекстов**: `users`, `catalog`, `orders`, `payments` не импортируют домены друг друга.
4. **Общение контекстов** — через явно объявленные интерфейсы-порты:
   - `orders` → `catalog`: порт `CatalogGateway` (адаптер `CatalogGatewayAdapter`);
   - `orders` → `payments`: порт `PaymentClient` (адаптер `PaymentClientAdapter`);
   - внутри `payments` — два независимых порта шлюзов с разными API:
     `PaymentGateway` (карточный, одношаговый `charge`) и `PayPalGateway`
     (двухшаговый `createPayment` + `capturePayment`);
   - доменные события (`orders.order_created/paid/cancelled`) публикуются через `EventPublisher`.
5. **Репозиторий — интерфейс** (`application/ports.ts`), реализация — `infrastructure/postgres/*`.
6. **Use cases отделены от HTTP**: контроллеры только извлекают данные запроса и вызывают use cases.
7. **Контроллеры не обращаются к БД**: весь SQL — в репозиториях инфраструктурного слоя.

Цены во всех таблицах и в коде хранятся целыми числами **в копейках/центах** (`price_kopecks`, `total_kopecks`,
`amount_kopecks`); float-арифметика не используется. Валюта (`currency`: RUB/USD/EUR) хранится у товара,
заказа и платежа; все позиции одного заказа — в одной валюте (проверяется в use case `Checkout`),
платёж и возврат выполняются в валюте заказа (проверяется в `RefundPayment` и заглушках шлюзов).

## HTTP API

Все эндпоинты под префиксом `/api`. Авторизация — заголовок `Authorization: Bearer <token>`.

| Метод | Путь | Доступ | Описание |
|-------|------|--------|----------|
| POST | `/auth/register` | — | Регистрация покупателя `{email, password, name}` → `{token, user}` |
| POST | `/auth/login` | — | Вход `{email, password}` → `{token, user}` |
| GET | `/auth/me` | авторизован | Текущий пользователь |
| GET | `/products` | — | Каталог товаров |
| GET | `/products/:id` | — | Карточка товара |
| POST | `/products` | admin | Создать товар `{name, priceKopecks, stock, description?, currency?}` (currency: RUB/USD/EUR, по умолчанию RUB) |
| PATCH | `/products/:id/stock` | admin | Изменить остаток `{delta}` |
| GET | `/cart` | покупатель | Корзина |
| POST | `/cart` | покупатель | Добавить товар `{productId, quantity}` |
| DELETE | `/cart/:productId` | покупатель | Убрать товар из корзины |
| POST | `/orders/checkout` | покупатель | Оформить заказ из корзины (списание остатков) |
| POST | `/orders/:id/pay` | покупатель | Оплатить свой заказ: `{method: "card", cardNumber}` или `{method: "paypal", paypalEmail}` |
| POST | `/orders/:id/cancel` | покупатель | Отменить свой заказ (неоплаченный или оплаченный; доставленный — нельзя) |
| POST | `/orders/:id/deliver` | admin | Отметить оплаченный заказ доставленным |
| GET | `/orders` | покупатель | Свои заказы |
| GET | `/orders/all` | admin | Все заказы |

Ошибки возвращаются в виде `{ "error": { "code", "message" } }` с соответствующим HTTP-статусом
(400/401/403/404/409/422/500).
