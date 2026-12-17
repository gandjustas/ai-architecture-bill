# Shop Order Service

Веб-сервис управления заказами интернет-магазина: каталог товаров, корзина,
оформление и оплата заказов, отмена с возвратом остатков.

**Стек:** Node.js, TypeScript, Express, PostgreSQL. Цены хранятся в копейках
(целые числа). Архитектура — гексагональная (ports & adapters).

## Запуск

```bash
npm install
npm run build   # компиляция TypeScript в dist/
npm start       # запуск (использует DATABASE_URL и PORT из окружения)
npm test        # автоматические тесты (vitest, требуют запущенный PostgreSQL)
```

Переменные окружения:

- `DATABASE_URL` — строка подключения к PostgreSQL (обязательна);
- `PORT` — порт HTTP-сервера (по умолчанию 3000);
- `JWT_SECRET` — секрет подписи токенов (по умолчанию `dev-secret-change-me`).

Схема БД создаётся автоматически при старте (`PostgresSchema.init()`).

## Архитектура

```
src/
  domain/                 # чистая доменная логика (без Express/PG/внешних библиотек)
    shared/               # Actor, Role, доменные ошибки
    users/                # сущность, порты (репозиторий, хешер, токены), use cases
    catalog/              # товары (цена в копейках, остаток), use cases
    orders/               # заказ, корзина, use cases; порты CatalogGateway и PaymentService
    payments/             # платёж, порт шлюза, use case оплаты карты
  adapters/
    inbound/http/         # Express: контроллеры, роутеры, auth-мидлвари, error handler
    outbound/postgres/    # репозитории и CatalogGateway на pg
    outbound/security/    # bcrypt-хешер, JWT-сервис
    outbound/payment/     # StubPaymentGateway (заглушка платёжного шлюза)
  di/container.ts         # composition root: связывает порты с адаптерами
  app.ts                  # сборка Express-приложения
  main.ts                 # точка входа
```

Правила:

1. Домен не зависит от Express, PostgreSQL и внешних библиотек.
2. Контексты `users`, `catalog`, `orders`, `payments` изолированы; общаются
   только через явно объявленные интерфейсы (`CatalogGateway`, `PaymentService`).
3. Репозитории — интерфейсы в домене, реализации в `adapters/outbound`.
4. Use cases отделены от HTTP-контроллеров; контроллеры не обращаются к БД.

## API

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| POST | `/api/auth/register` | публично | регистрация (`{email, password, role?}`) |
| POST | `/api/auth/login` | публично | вход, возвращает JWT |
| GET | `/api/products` | авторизация | каталог товаров |
| POST | `/api/products` | админ | создать товар (`{name, priceCents, stock}`) |
| PATCH | `/api/products/:id` | админ | обновить товар |
| GET | `/api/cart` | покупатель | корзина |
| POST | `/api/cart/items` | покупатель | добавить товар (`{productId, quantity}`) |
| DELETE | `/api/cart/items/:productId` | покупатель | убрать позицию |
| DELETE | `/api/cart` | покупатель | очистить корзину |
| POST | `/api/orders` | покупатель | оформить заказ из корзины (списание остатков) |
| GET | `/api/orders` | все | свои заказы; админ видит все |
| GET | `/api/orders/:id` | владелец/админ | заказ |
| POST | `/api/orders/:id/pay` | владелец | оплата картой или PayPal (`{method, cardNumber?\|payerEmail?}`) |
| POST | `/api/orders/:id/cancel` | владелец/админ | отмена (pending или paid; refund + возврат остатков + уведомление) |
| POST | `/api/orders/:id/deliver` | админ | отметить оплаченный заказ доставленным |

Аутентификация: заголовок `Authorization: Bearer <token>`.

## Заглушки платёжных шлюзов

Покупатель выбирает способ оплаты полем `method` (`card` или `paypal`).

**Карточный шлюз** (`StubPaymentGateway`, API `charge`): номер карты,
начинающийся с `5`, отклоняется (HTTP 402 `PAYMENT_DECLINED`, заказ остаётся
`pending`); остальные 16-значные номера — одобряются.

**PayPal** (`StubPayPalGateway`, API отличается от карточного: сначала
`createPayment` — создаёт сессию с approval URL, затем `executePayment` —
списывает): payer email на домене `@declined.example.com` отклоняется,
остальные валидные email — одобряются.

Каждый платёж сохраняется в таблице `payments` (статус, сумма, метод и
детали: последние 4 цифры карты либо email плательщика).

## Отмена заказа и возврат денег

Статусы заказа: `pending` → `paid` → `delivered`, либо `cancelled`.

- Отменить можно `pending` и `paid` заказ; **после доставки (`delivered`)
  отменить нельзя** (409). Статус `delivered` выставляет администратор
  через `POST /api/orders/:id/deliver` (только для оплаченных заказов).
- Если заказ оплачен, при отмене создаётся **refund** через того же
  провайдера, которым платили: карточный шлюз (`refund`) или PayPal
  (`refundPayment`). Возврат сохраняется в таблице `refunds`.
- Остатки всегда возвращаются на склад.
- Покупателю отправляется **уведомление** об отмене (`StubOrderNotifier` —
  заглушка: пишет в лог и хранит сообщения в памяти; в реальной системе
  здесь была бы отправка e-mail/SMS).

## Поведение при оформлении заказа

Остатки списываются атомарным условным `UPDATE ... WHERE stock >= quantity`.
Если остатка не хватает, ранее зарезервированные количества возвращаются
на склад (компенсирующее действие), заказ не создаётся.