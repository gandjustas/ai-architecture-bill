# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL, гексагональная архитектура (ports and adapters).
Все денежные суммы хранятся и передаются в **копейках** (целые числа, поля `*Kopecks`).

## Запуск

```bash
npm install
cp .env.example .env        # задать DATABASE_URL, AUTH_SECRET, ADMIN_EMAIL/ADMIN_PASSWORD
npm run build
npm run migrate             # применяет migrations/*.sql
npm start
npm test                    # тесты use cases на in-memory адаптерах, без БД
```

Если заданы `ADMIN_EMAIL` и `ADMIN_PASSWORD`, при старте создаётся администратор.

## Архитектура

```
src/
  shared/                 общее ядро
    domain/               Money, Actor/Role, доменные ошибки
    application/          технические порты: IdGenerator, Clock, TransactionRunner, EventBus
    infrastructure/       PostgreSQL (Database, транзакции), in-process шина событий, HTTP-утилиты
  users/ | catalog/ | orders/ | payments/     ограниченные контексты
    domain/               сущности и правила; без Express, pg и прочих библиотек
    application/          use cases и порты (интерфейсы репозиториев и шлюзов)
    contracts/            ПУБЛИЧНЫЙ контракт контекста: API для других контекстов и события
    infrastructure/       адаптеры: Pg*Repository, шлюзы, http/*Router
  compositionRoot.ts      связывание портов с адаптерами и контекстов между собой
  main.ts                 точка входа
```

Правила зависимостей:

- `domain` зависит только от `shared/domain`.
- `application` зависит от своего `domain`, своих портов, `shared/application` и
  собственного `contracts` (реализует его).
- Контекст обращается к другому контексту **только** через его `contracts`, и только из
  своего слоя `infrastructure` (адаптер-переводчик, anti-corruption layer). Use cases
  работают с собственными портами (`CatalogGateway`, `OrdersGateway`).
- Репозитории — интерфейсы в `application/ports.ts`, реализации — `infrastructure/Pg*Repository.ts`.
- HTTP-контроллеры (`infrastructure/http/*Router.ts`) только разбирают запрос и вызывают
  use case; к БД они не обращаются.
- В БД у каждого контекста своя схема (`users`, `catalog`, `orders`, `payments`), внешних
  ключей между схемами нет.

### Взаимодействие контекстов

| Откуда → куда       | Способ                                                                 |
|---------------------|------------------------------------------------------------------------|
| HTTP → users        | `AuthApi.authenticate` (через middleware, собранный в composition root)|
| orders → catalog    | порт `CatalogGateway` → адаптер → контракт `CatalogApi` (`reserveStock`, `releaseStock`, `getProducts`) |
| payments → orders   | порт `OrdersGateway` → адаптер → контракт `OrdersPaymentApi`           |
| payments ⇒ orders   | событие `payments.PaymentSucceeded` → `MarkOrderPaid`                  |
| orders ⇒ *          | события `orders.OrderPlaced`, `orders.OrderCancelled`, `orders.OrderPaid` |

### Согласованность

- Оформление заказа — одна транзакция: блокировка корзины → списание остатков (строки
  товаров блокируются в порядке id) → создание заказа → очистка корзины.
- Отмена — одна транзакция: блокировка заказа → проверка статуса `PENDING_PAYMENT` →
  возврат остатков.
- Оплата блокирует заказ (`SELECT … FOR UPDATE`), поэтому параллельные оплата и отмена
  невозможны; уникальный индекс не даёт оплатить заказ дважды. Отклонённые платежи
  сохраняются в истории.
- Транзакция передаётся репозиториям неявно через `AsyncLocalStorage`, поэтому use case
  не знает о PostgreSQL — он видит только порт `TransactionRunner`.
- Шина событий синхронная и выполняется в транзакции публикующего use case. Для выноса
  контекстов в отдельные сервисы её нужно заменить на transactional outbox + брокер.
  Ограничение заглушки: списание по карте происходит внутри транзакции; с реальным
  шлюзом нужен двухфазный платёж (авторизация → подтверждение) или компенсация.

## HTTP API

Аутентификация: `Authorization: Bearer <token>` (токен из `/auth/login`).

| Метод и путь                    | Кто          | Описание |
|---------------------------------|--------------|----------|
| `POST /auth/register`           | все          | `{email, password}` — регистрация покупателя |
| `POST /auth/login`              | все          | `{email, password}` → `{token, user}` |
| `GET /auth/me`                  | вошедший     | текущий пользователь |
| `POST /users`                   | admin        | `{email, password, role}` — создать пользователя/администратора |
| `GET /products`, `GET /products/:id` | все     | каталог |
| `POST /products`                | admin        | `{name, description?, priceKopecks, stock}` |
| `PATCH /products/:id`           | admin        | любые из `{name, description, priceKopecks, stock}` |
| `GET /cart`                     | вошедший     | корзина с ценами и суммой |
| `POST /cart/items`              | вошедший     | `{productId, quantity?}` — добавить |
| `PUT /cart/items/:productId`    | вошедший     | `{quantity}` — изменить количество |
| `DELETE /cart/items/:productId` | вошедший     | убрать позицию |
| `DELETE /cart`                  | вошедший     | очистить корзину |
| `POST /orders`                  | вошедший     | оформить заказ из корзины (списывает остатки) |
| `GET /orders`                   | вошедший     | покупатель — свои заказы, admin — все |
| `GET /orders/:id`               | владелец/admin | заказ |
| `POST /orders/:id/cancel`       | владелец/admin | отменить неоплаченный заказ (возврат остатков) |
| `POST /orders/:id/payment`      | владелец     | `{card: {number, expMonth, expYear, cvc, holder}}` — оплатить |
| `GET /orders/:id/payments`      | владелец/admin | история попыток оплаты |

Ошибки: `{ "error": { "code", "message" } }`; 400 — валидация, 401, 403, 404,
409 — конфликт состояния (нет остатка, заказ уже оплачен/отменён), 422 — платёж отклонён.

### Тестовые карты (заглушка шлюза)

| Номер                 | Результат |
|-----------------------|-----------|
| `4242 4242 4242 4242` | успех |
| `4000 0000 0000 0002` | отказ: недостаточно средств |
| `4000 0000 0000 0069` | отказ: карта заблокирована |

Номер карты нигде не сохраняется — в БД пишутся только последние 4 цифры.
