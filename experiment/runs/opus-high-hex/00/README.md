# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Гексагональная архитектура (ports and adapters),
четыре ограниченных контекста: **users**, **catalog**, **orders**, **payments**.
Все суммы хранятся и передаются в копейках (целые числа, `BIGINT` в БД).

## Запуск

```bash
npm install
cp .env.example .env          # заполнить DATABASE_URL, AUTH_TOKEN_SECRET, ADMIN_*
npm run migrate               # создаёт схемы users, catalog, orders, payments
npm run dev                   # или: npm run build && npm start
npm test                      # юнит-тесты домена и use cases (без БД и HTTP)
npm run arch:check            # автоматическая проверка архитектурных правил
```

## Структура

```
src/
  shared/                     общее ядро (без зависимостей)
    domain/                   Money, базовые ошибки, Guard, Page
    application/              порты: TransactionManager, EventPublisher/Subscriber, Clock, IdGenerator; Principal
  platform/                   технические адаптеры общего назначения
    db/                       PgDatabase (пул + транзакции через AsyncLocalStorage), миграции
    events/                   InMemoryEventBus
    http/                     createApp, аутентификация, валидация формы запроса, маппинг ошибок
  <context>/                  users | catalog | orders | payments
    domain/                   сущности, value objects, доменные ошибки, интерфейсы репозиториев
    application/              use cases и порты, нужные use cases
    api/                      опубликованный интерфейс для других контекстов (catalog, orders)
    contracts/                опубликованные интеграционные события (orders, payments)
    infrastructure/           адаптеры: Pg*Repository, шлюзы к другим контекстам, крипто, платёжная заглушка
    interface/http/           Express-роутеры (контроллеры)
    module.ts                 сборка контекста (связывание портов с адаптерами)
  main.ts                     composition root
migrations/001_init.sql       по схеме БД на контекст, без внешних ключей между схемами
tests/                        тесты на фейковых адаптерах портов
```

## Как выполнены требования к архитектуре

| Требование | Реализация |
|---|---|
| Ports and adapters | Порты — интерфейсы в `domain/` и `application/`; адаптеры — `infrastructure/`, `interface/http/`, `platform/`. Связывание только в `module.ts` и `main.ts`. |
| Домен не зависит от Express/PostgreSQL/библиотек | `domain/` импортирует только свой домен и `shared/domain`. Даже встроенные модули Node.js там не используются. |
| Контексты разделены | Отдельные папки и схемы БД; общий код только в `shared` (Money, ошибки, порты). |
| Общение только через интерфейсы/события | orders → catalog: порт `CatalogGateway` → адаптер → `catalog/api/CatalogApi`. payments → orders: порт `OrderGateway` → адаптер → `orders/api/OrdersApi`. payments → orders: событие `payments.PaymentSucceeded` → `MarkOrderPaid`. orders публикует `OrderPlaced/OrderCancelled/OrderPaid`. |
| Репозиторий — интерфейс | `UserRepository`, `ProductRepository`, `CartRepository`, `OrderRepository`, `PaymentRepository` в `domain/`; реализации `Pg*Repository` в `infrastructure/`. |
| Use cases отдельно от контроллеров | Классы в `application/`; роутеры только разбирают запрос, вызывают use case и сериализуют ответ. |
| Контроллеры не ходят в БД | Роутеры получают только use cases; правило `controllers-do-not-touch-db` в `.dependency-cruiser.cjs`. |

Правила зависимостей проверяются `npm run arch:check` (dependency-cruiser): чистота домена и
use cases, изоляция контекстов, запрет доступа к БД из контроллеров, отсутствие циклов.

## Ключевые сценарии и согласованность

- **Оформление заказа** (`PlaceOrder`): в одной транзакции каталог блокирует строки товаров
  (в порядке id — без взаимоблокировок), проверяет и списывает остатки, фиксирует цены;
  создаётся заказ `pending_payment`, корзина очищается. Не хватает хотя бы одного товара —
  не списывается ничего (`409 INSUFFICIENT_STOCK`).
- **Отмена** (`CancelOrder`): только `pending_payment`; заказ блокируется, остатки возвращаются
  на склад в той же транзакции. Покупатель отменяет свои заказы, администратор — любые.
- **Оплата** (`PayOrder`): карта проверяется в домене (Луна, срок, CVC); заказ блокируется,
  поэтому оплата не пересекается с отменой и повторной оплатой; дополнительно частичный
  уникальный индекс разрешает один успешный платёж на заказ. Хранятся только бренд и последние
  4 цифры карты. Заглушка шлюза: карта на `0002` — отказ, на `9995` — недостаточно средств.
- **События** доставляются синхронно в транзакции публикующего use case. При разделении на
  сервисы `InMemoryEventBus` заменяется на outbox + брокер без изменений в use cases.

## API

Авторизация: `Authorization: Bearer <accessToken>` из `/auth/login`.

| Метод и путь | Кто | Описание |
|---|---|---|
| `POST /auth/register` `{email, password}` | все | регистрация покупателя |
| `POST /auth/login` `{email, password}` | все | токен доступа |
| `GET /auth/me` | авторизованный | текущий пользователь |
| `GET /products?limit&offset` | все | каталог |
| `GET /products/:id` | все | товар |
| `POST /products` `{name, description?, priceKopecks, stock}` | админ | создать товар |
| `PATCH /products/:id` `{name?, description?, priceKopecks?, stock?}` | админ | изменить товар/остаток |
| `GET /cart` | авторизованный | корзина с текущими ценами |
| `POST /cart/items` `{productId, quantity}` | авторизованный | добавить в корзину |
| `PUT /cart/items/:productId` `{quantity}` | авторизованный | изменить количество |
| `DELETE /cart/items/:productId` | авторизованный | убрать позицию |
| `DELETE /cart` | авторизованный | очистить корзину |
| `POST /orders` | авторизованный | оформить заказ из корзины |
| `GET /orders?limit&offset&customerId` | авторизованный | свои заказы; админ — все (фильтр `customerId`) |
| `GET /orders/:id` | владелец / админ | заказ |
| `POST /orders/:id/cancel` | владелец / админ | отменить неоплаченный заказ |
| `POST /payments` `{orderId, card:{number, expMonth, expYear, cvc, holderName?}}` | владелец заказа | оплата: `201` успех, `402` отказ |

Ошибки: `{"error": {"code": "...", "message": "..."}}` с кодами 400/401/403/404/409.

Администратор создаётся при старте из `ADMIN_EMAIL`/`ADMIN_PASSWORD`; публичная регистрация
создаёт только покупателей.
