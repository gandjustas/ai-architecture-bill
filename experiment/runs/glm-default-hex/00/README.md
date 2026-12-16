# Order Management Service (гексагональная архитектура)

Веб-сервис управления заказами интернет-магазина: Node.js + TypeScript + Express + PostgreSQL.
Цены хранятся **в копейках** (целые числа), плавающая точка в деньгах не участвует.

## Возможности

- регистрация и вход (JWT), роли: `customer` и `admin`;
- каталог товаров: название, цена (копейки), остаток на складе;
- корзина покупателя (добавление / изменение количества / удаление);
- оформление заказа из корзины с **атомарным списанием остатков**;
- оплата заказа картой через **платёжный шлюз-заглушку**;
- отмена ещё не оплаченного заказа с **возвратом остатков на склад**;
- покупатель видит свои заказы, администратор — все (с фильтром по покупателю).

## Быстрый старт

```bash
# 1. PostgreSQL (или используйте свой сервер)
docker compose up -d

# 2. Зависимости
npm install

# 3. Конфигурация
copy .env.example .env        # Windows (в *nix: cp .env.example .env)
# отредактируйте DATABASE_URL и JWT_SECRET

# 4. Сборка и запуск (схема БД создаётся автоматически при старте)
npm run build
npm start
# или одной командой: npm run dev
```

Требуется Node.js >= 20. Сервис ничего не устанавливает и не запускает сам — все шаги выполняются вручную.

### Переменные окружения

| Переменная     | Назначение                                            |
|----------------|-------------------------------------------------------|
| `PORT`         | HTTP-порт (по умолчанию 3000)                          |
| `DATABASE_URL` | Строка подключения к PostgreSQL                        |
| `JWT_SECRET`   | Секрет для подписи JWT (HS256), минимум 16 символов    |
| `ADMIN_EMAILS` | Список e-mail через запятую: при регистрации такой аккаунт получает роль `admin` |

## API

Все ответы об ошибках имеют вид:

```json
{ "error": { "code": "CONFLICT", "message": "...", "details": { ... } } }
```

Коды доменных ошибок маппятся на HTTP: `VALIDATION_ERROR` → 400, `UNAUTHORIZED` → 401,
`FORBIDDEN` → 403, `NOT_FOUND` → 404, `CONFLICT` → 409.

| Метод | Путь | Доступ | Описание |
|-------|------|--------|----------|
| GET    | `/health`                     | —        | Проверка живости |
| POST   | `/auth/register`              | —        | Регистрация (`{email, password}`) → токен |
| POST   | `/auth/login`                 | —        | Вход → токен |
| GET    | `/auth/me`                    | bearer   | Текущий субъект (`{actor}`) |
| GET    | `/products?limit&offset`      | —        | Каталог |
| GET    | `/products/:id`               | —        | Товар |
| POST   | `/products`                   | admin    | Создать товар (`{title, description?, priceKopecks, stock}`) |
| GET    | `/cart`                       | bearer   | Корзина с текущими ценами и остатками |
| POST   | `/cart/items`                 | bearer   | Добавить товар (`{productId, quantity}`) |
| PATCH  | `/cart/items/:productId`      | bearer   | Изменить количество (`{quantity}`) |
| DELETE | `/cart/items/:productId`      | bearer   | Удалить из корзины |
| POST   | `/orders`                     | bearer   | Оформить заказ из корзины |
| GET    | `/orders?limit&offset&userId` | bearer   | Свои заказы; admin — все (+ фильтр `?userId=`) |
| GET    | `/orders/:id`                 | bearer   | Заказ (свой или любой для admin) |
| POST   | `/orders/:id/cancel`          | bearer   | Отмена неоплаченного заказа, остатки возвращаются |
| POST   | `/orders/:orderId/payment`    | bearer   | Оплатить картой (`{card: {number, expMonth, expYear, cvv}}`) |

### Пример сценария (curl)

```bash
# регистрация покупателя
curl -X POST localhost:3000/auth/register -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"secret123"}'
TOKEN=...  # из ответа

# администратор создаёт товар (email админа должен быть в ADMIN_EMAILS)
curl -X POST localhost:3000/products -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"title":"Кофемолка","description":"100 г","priceKopecks":299000,"stock":5}'

# корзина -> заказ -> оплата
curl -X POST localhost:3000/cart/items -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"productId":"<uuid>","quantity":2}'
curl -X POST localhost:3000/orders -H "Authorization: Bearer $TOKEN"
ORDER_ID=...
curl -X POST localhost:3000/orders/$ORDER_ID/payment -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"card":{"number":"4242 4242 4242 4242","expMonth":12,"expYear":2030,"cvv":"123"}}'
```

### Тестовые карты заглушки

| Номер | Результат |
|-------|-----------|
| `4242 4242 4242 4242` | успех (Luhn-валидная) |
| `4000 0000 0000 0002` | отказ (`409 Payment declined`) |
| любое с ошибкой Luhn / просроченное / с плохим CVV | `400 InvalidCardError` |

Заглушка детерминирована, сеть не используется. Raw-данные карты не сохраняются —
в БД пишутся только `gateway_transaction_id` и последние 4 цифры.

## Архитектура

Гексагональная архитектура (ports & adapters) + ограниченные контексты.

```
                       ┌──────────────────────────────────┐
                       │          Composition root         │
                       │        src/composition/*          │
                       │  (binds ports to adapters here)   │
                       └────────────────┬─────────────────┘
            Express ──► presentation ──► application (use cases) ──► domain
                                          │ ports (interfaces)
             ┌────────────────────────────┼────────────────────────────┐
       PostgreSQL adapters          In-memory event bus          Fake gateway
       (repositories, schema)       (shared/infrastructure)      (payments)
```

Правила зависимостей (соблюдаются структурно):

- **domain** не зависит ни от чего, кроме shared kernel (`src/shared/domain`): ни Express, ни `pg`, ни внешних библиотек;
- **application** (use cases) зависит только от своего домена и интерфейсов-портов; репозитории и внешние сервисы — это интерфейсы;
- **infrastructure** — реализации портов: PostgreSQL-репозитории, scrypt-хеширование, HS256 JWT, шина событий, шлюз-заглушка;
- **presentation** — HTTP-адаптеры: контроллеры только парсят ввод, вызывают use case и формируют ответ; **к БД контроллеры не обращаются**;
- **composition root** (`src/composition`) — единственное место, где порты связываются с реализациями.

```
src/
├── main.ts                          # запуск: контейнер -> express -> http
├── composition/
│   ├── container.ts                 # сборка всех контекстов
│   └── adapters/                    # межконтекстные glue-адаптеры
├── shared/
│   ├── domain/                      # errors, money (копейки), actor, events, id-generator
│   ├── application/ports/           # PasswordHasher, TokenService
│   ├── infrastructure/              # config, pg pool+schema, scrypt, jwt, event bus, uuid
│   └── presentation/http/           # auth-middleware, error-handler, validate, app
└── contexts/
    ├── users/       (domain | application | infrastructure | presentation/http)
    ├── catalog/     (…)
    ├── orders/      (… + cart внутри этого контекста)
    └── payments/    (…)
```

### Ограниченные контексты и их интеграция

Контексты **не импортируют внутренности друг друга**. Точки интеграции:

| Направление | Механизм | Где определён контракт |
|-------------|----------|------------------------|
| orders → catalog | Порт `CatalogGateway` (snapshot товаров, атомарные reserve/release остатков). Адаптер `CatalogGatewayAdapter` в composition root оборачивает публичный `CatalogApi` каталога и переводит его ошибки в ошибки контекста orders | `orders/application/ports/catalog-gateway.ts`, `catalog/application/catalog-api.ts` |
| payments → orders | Порт `OrderGateway` (проекция заказа для оплаты). Адаптер `OrderGatewayAdapter` | `payments/application/ports/order-gateway.ts` |
| payments → orders | **Событие** `payments.payment-succeeded` через `DomainEventBus`; orders подписывается обработчиком `OnPaymentSucceeded` и переводит заказ в `paid` | `payments/application/events/payment-succeeded.ts` |
| users → shared | Порты `PasswordHasher` и `TokenService` (scrypt и JWT — заменимые адаптеры) | `shared/application/ports/*` |

Каждый контекст имеет собственный **schema в PostgreSQL** (`users`, `catalog`, `orders`, `payments`);
внешних ключей между схемами нет — целостность на стыках обеспечивают use cases.

### Модель остатков (важно)

1. Корзина хранит только `productId` + `quantity` — цены берутся из каталога в момент просмотра и оформления.
2. При оформлении заказа (`PlaceOrder`) остатки **списываются атомарно** (условный `UPDATE ... WHERE stock >= qty` в одной транзакции, all-or-nothing).
3. Если после списания вставка заказа не удалась — **компенсация**: остатки возвращаются (`releaseStock`).
4. Отмена неоплаченного заказа возвращает остатки на склад. Оплаченный заказ отменить нельзя (`409`).
5. Оплата не трогает склад: остатки уже зарезервированы заказом.

### Согласованность оплаты

`PayOrder` сохраняет платёж и публикует событие; заказ помечается оплаченным подписчиком.
Обработчик идемпотентен (перевод возможен только из статуса `pending_payment`, повторная оплата
блокируется проверкой `hasSucceededForOrder`). В in-memory шине сбой обработчика логируется —
в продакшене это место заменяется брокером + outbox без изменений в домене и use cases.

### Безопасность и данные

- пароли: scrypt (node:crypto), формат `scrypt:<salt>:<hash>`, сравнение `timingSafeEqual`;
- токены: HS256 JWT, TTL 24 часа, stateless-проверка в middleware;
- валидация ввода: контроллеры через `shared/presentation/http/validate` + повторные инварианты в домене;
- все SQL — параметризованные; UUID-параметры дополнительно валидируются по формату.

## Как расширять

- **Реальный платёжный шлюз**: новый класс, реализующий `PaymentGateway` (порты `application/ports/payment-gateway.ts`), подмена в `composition/container.ts`. Домен и use cases не меняются.
- **Брокер сообщений вместо in-memory шины**: реализовать `DomainEventBus` (RabbitMQ/Kafka) — контракты уже есть.
- **Другая БД**: реализовать интерфейсы `*Repository` — домену всё равно.
- **Мягкое удаление/админ-управление каталогом**: добавить use cases в контекст catalog, домен уже поддерживает `increaseStock`/`decreaseStock`.

## Осознанные упрощения (для учебного проекта)

- событийная шина in-memory, без persistence/outbox;
- резерв остатков живёт до оплаты/отмены (нет тайм-аута резервов);
- нет тестов, миграций-фреймворка и rate limiting;
- регистрация единственных админов — через `ADMIN_EMAILS`.
