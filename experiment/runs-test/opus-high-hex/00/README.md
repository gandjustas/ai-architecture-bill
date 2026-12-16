# Orders service

Сервис управления заказами интернет-магазина: Node.js, TypeScript, Express, PostgreSQL.
Все суммы хранятся целым числом копеек (`priceKopecks`, `totalKopecks`, `amountKopecks`).

## Запуск

```bash
npm install
npm run build
DATABASE_URL=postgres://... npm start   # порт из PORT, по умолчанию 4206
npm test                                # нужна DATABASE_URL; тесты пересоздают схему public
```

Переменные окружения (если не заданы, берутся из `.env`): `DATABASE_URL`, `PORT`, `TOKEN_SECRET`,
`ADMIN_EMAIL` / `ADMIN_PASSWORD` — администратор создаётся при старте. Миграции применяются автоматически.

## Архитектура (ports and adapters)

```
src/
  shared/      общее ядро: доменные ошибки, Actor/роли, копейки; порты TransactionManager/Clock/IdGenerator;
               Postgres (пул + транзакция через AsyncLocalStorage), мигратор; HTTP-хелперы, маппинг ошибок
  users/       регистрация, вход, токены, роли customer/admin
  catalog/     товары, цена, остаток; публичный CatalogApi (getProducts / reserveStock / releaseStock)
  orders/      корзина, заказы, отмена; порт CatalogGateway; публичный OrdersApi для оплаты
  payments/    оплата картой; порты PaymentGateway (заглушка) и OrdersPort
  bootstrap/   composition root: сборка зависимостей, адаптеры между контекстами, Express-приложение
```

Каждый контекст разделён на `domain` (сущности, правила, интерфейсы репозиториев — без внешних зависимостей),
`application` (use cases и порты), `infrastructure` (Pg-репозитории, внешние сервисы) и `http` (контроллеры,
которые вызывают только use cases). Контексты не импортируют друг друга: orders описывает нужный ему порт
`CatalogGateway`, payments — порт `OrdersPort`, а адаптеры к публичным API других контекстов живут в
`src/bootstrap/adapters`. Правила проверяются тестом `test/architecture.test.ts`.

Согласованность: оформление заказа (списание остатков с блокировкой строк товаров в порядке id + создание заказа +
очистка корзины), отмена (возврат остатков) и оплата (блокировка заказа, платёж, перевод в `paid`) выполняются
в одной транзакции БД. Уникальный индекс не даёт записать два успешных платежа на заказ.

## API

| Метод | Путь | Доступ |
|---|---|---|
| POST | `/auth/register` `{email, password, name?}` | все (создаёт покупателя) |
| POST | `/auth/login` `{email, password}` → `{token, user}` | все |
| GET | `/auth/me` | авторизованные |
| GET | `/products`, `/products/:id` | все |
| POST | `/products` `{name, description?, priceKopecks, stock}` | admin |
| PATCH | `/products/:id` | admin |
| GET / DELETE | `/cart` | покупатель |
| POST | `/cart/items` `{productId, quantity}` | покупатель |
| PUT / DELETE | `/cart/items/:productId` | покупатель |
| POST | `/orders` — оформить заказ из корзины | авторизованные |
| GET | `/orders`, `/orders/:id` — свои; admin видит все | авторизованные |
| POST | `/orders/:id/cancel` — только неоплаченный | владелец или admin |
| POST | `/orders/:id/payment` `{cardNumber, expMonth, expYear, cvc, cardHolder?}` | владелец |

Заглушка шлюза одобряет любую валидную (Luhn) карту, кроме `4000000000000002` (card_declined) и
`4000000000009995` (insufficient_funds) — на них возвращается 402, заказ остаётся неоплаченным.
