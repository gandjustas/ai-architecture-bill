# Shop Order Service

Сервис управления заказами интернет-магазина: Node.js, TypeScript, Express, PostgreSQL.
Цены и суммы хранятся в копейках (целые числа).

## Архитектура (hexagonal, ports & adapters)

```
src/
  shared/                     общее ядро: ошибки, валидация, инфраструктура БД
  contexts/
    users/                    контекст пользователей и аутентификации
      domain/                 User, Actor, порты: UserRepository, PasswordHasher, TokenService
      application/            RegisterUser, LoginUser, Authenticate
      infrastructure/         PgUserRepository, ScryptPasswordHasher, HmacTokenService
    catalog/                  контекст каталога и склада
      domain/                 Product, порты: ProductRepository
      application/            CreateProduct, UpdateProduct, GetProduct, ListProducts, InventoryService
      infrastructure/         PgProductRepository
    orders/                   контекст корзины и заказов
      domain/                 Cart, Order, порты: CartRepository, OrderRepository, CatalogGateway
      application/            AddItemToCart, GetCart, RemoveFromCart, CheckoutCart,
                              ListOrders, GetOrder, CancelOrder, MarkOrderPaid
      infrastructure/         PgCartRepository, PgOrderRepository
    payments/                 контекст платежей
      domain/                 Payment, Luhn, порты: PaymentGateway, PaymentRepository, OrderPaymentPort
      application/            PayOrder, GetOrderPayment
      infrastructure/         PgPaymentRepository, StubPaymentGateway
  composition/                composition root: адаптеры-мосты между контекстами + bootstrap
  http/                       контроллеры, middleware, маршруты (только вызовы use cases)
```

Правила, которые соблюдаются:

- Домен и application-слой не знают про Express, PostgreSQL и pg — только порты.
- Репозитории — интерфейсы в домене, реализации — в infrastructure.
- Контексты изолированы; общение только через явно объявленные порты:
  - `orders` -> `catalog` через порт `CatalogGateway` (адаптер `CatalogGatewayAdapter`);
  - `payments` -> `orders` через порт `OrderPaymentPort` (адаптер `OrdersPaymentAdapter`).
- Контроллеры не обращаются к базе — только к use cases.
- Уведомление о необработанных ошибках — центральный error handler; доменные ошибки
  (ValidationError/UnauthorizedError/ForbiddenError/NotFoundError/ConflictError)
  маппятся на HTTP-статусы.

## Запуск

```bash
npm install
npm run build        # компиляция TypeScript в dist/
npm start            # нужен DATABASE_URL; порт из переменной PORT (по умолчанию 3000)
npm test             # интеграционные + доменные тесты (node:test + tsx)
npm run migrate      # применить схему к DATABASE_URL
```

Переменные окружения: `DATABASE_URL` (обязательна), `PORT`, `DATABASE_SCHEMA`,
`ADMIN_EMAIL` (по умолчанию `admin@shop.local`), `ADMIN_PASSWORD` (по умолчанию
`admin-admin-12345`), `TOKEN_SECRET`, `TOKEN_TTL_SECONDS`.

При старте сервис применяет схему и создаёт администратора (idempotent).

## API

| Метод и путь | Доступ | Описание |
|---|---|---|
| `POST /api/auth/register` | публично | регистрация покупателя `{email, password}` (роль `admin` запрещена) |
| `POST /api/auth/login` | публично | `{email, password}` -> `{token, user}` |
| `GET /api/auth/me` | токен | текущий пользователь |
| `GET /api/products` | публично | каталог |
| `GET /api/products/:id` | публично | один товар |
| `POST /api/products` | админ | создать товар `{title, priceKopecks, stock}` |
| `PATCH /api/products/:id` | админ | изменить цену/остаток/название |
| `GET /api/cart` | покупатель | корзина с ценами и итогом |
| `POST /api/cart/items` | покупатель | `{productId, quantity}` |
| `DELETE /api/cart/items/:productId` | покупатель | убрать позицию |
| `POST /api/orders` | покупатель | оформить заказ из корзины (списание остатков) |
| `GET /api/orders` | покупатель/админ | свои заказы / все заказы |
| `GET /api/orders/:id` | владелец/админ | заказ со снимком цен |
| `POST /api/orders/:id/cancel` | владелец/админ | отмена заказа (pending — просто отмена; paid — с возвратом денег) |
| `POST /api/orders/:id/deliver` | админ | отметить заказ доставленным (только из `paid`) |
| `POST /api/orders/:id/payment` | владелец/админ | оплата выбранным способом |
| `GET /api/orders/:id/payment` | владелец/админ | последний платёж по заказу |
| `GET /api/orders/:id/refund` | владелец/админ | возврат по заказу (после отмены оплаченного) |

Покупатель явно выбирает способ оплаты полем `method` в `POST /orders/:id/payment`.

Способы оплаты (оба — заглушки, каждая со своим API):

- **card** — `{method: "card", cardNumber}`. Все валидные по Luhn номера карт
  проводятся успешно, кроме `4000000000000002` (отказ `card_declined`). Ответ
  шлюза содержит id транзакции.
- **paypal** — `{method: "paypal", paypalAccount}`. PayPal-заглушка принимает
  аккаунт (email) вместо номера карты и возвращает capture id вместо id
  карточной транзакции. Все корректные email проводятся успешно, кроме
  `declined@example.com` (отказ `account_declined`).

Неудачная попытка сохраняется как платёж со статусом `failed` (с указанием
способа оплаты), заказ остаётся `pending`, оплату можно повторить — в том числе
другим способом.

Статусы заказа: `pending` -> `paid` (успешная оплата) -> `delivered` (админ
отмечает доставку, `POST /orders/:id/deliver`). Отмена возможна из `pending`
(деньги не двигались: просто возврат остатков) и из `paid` (сначала возврат
денег через провайдера, которым платили, затем возврат остатков; если возврат
не удался — заказ остаётся оплаченным). Из `delivered` отмена запрещена.
После успешной отмены покупателю отправляется уведомление (отправка — заглушка
`ConsoleOrderNotifier`, в тестах подменяется шпионом через конфиг бутстрапа).
Возвраты хранятся в таблице `refunds` и видны через `GET /orders/:id/refund`.
Списание и возврат остатков атомарны (условный `UPDATE` в транзакции).
