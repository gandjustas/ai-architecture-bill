# Shop Order Service

Сервис управления заказами интернет-магазина: Node.js, TypeScript, Express, PostgreSQL.
Деньги хранятся в минорных единицах своей валюты (копейки для RUB, центы для
USD/EUR) и всегда передаются вместе с кодом валюты (`RUB`, `USD`, `EUR`).

Регионы: `msk`, `spb`, `ekb` (справочник `shared/regions.ts`). Регион обязателен
при регистрации (`{region}` в `POST /auth/register`); staff-аккаунты получают
регион при бутстрапе (`ADMIN_REGION`/`MANAGER_REGION`/`SUPPORT_REGION`, по
умолчанию `msk`). При оформлении заказа покупатель указывает адрес доставки
(`POST /api/orders` c `deliveryAddress: {region, address}`) — регион адреса
становится регионом доставки заказа. Права staff скоупятся регионом:

| Возможность | customer | manager | support | admin |
|---|---|---|---|---|
| видит свои заказы (любой регион доставки) | да | да | да | да |
| видит/читает заказы своего региона | – | да | – | да |
| отменяет заказы | свои (до сборки) | – | – | своего региона (до сборки) |
| сборка/доставка | – | – | – | своего региона |
| платежи/возвраты чужих заказов (чтение) | свои | – | своего региона | своего региона |
| каталог | – | – | – | да (глобально) |

Manager/support/admin создаются при старте (idempotent), их учётные данные
задаются переменными `MANAGER_EMAIL`/`MANAGER_PASSWORD`,
`SUPPORT_EMAIL`/`SUPPORT_PASSWORD` (по умолчанию `manager@shop.local` /
`manager-manager-12345`, `support@shop.local` / `support-support-12345`).
Саморегистрация привилегированных ролей запрещена.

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
      domain/                 Product (цена + валюта), порты: ProductRepository
      application/            CreateProduct, UpdateProduct, GetProduct, ListProducts, InventoryService
      infrastructure/         PgProductRepository
    orders/                   контекст корзины и заказов
      domain/                 Cart, Order (одна валюта на заказ), порты: CartRepository,
                              OrderRepository, CatalogGateway, OrderRefundPort, OrderEventNotifier
      application/            AddItemToCart, GetCart, RemoveFromCart, CheckoutCart, ListOrders,
                              GetOrder, CancelOrder, MarkOrderPaid, MarkOrderDelivered
      infrastructure/         PgCartRepository, PgOrderRepository, ConsoleOrderNotifier
    payments/                 контекст платежей
      domain/                 Payment, Refund, Luhn, порты: CardPaymentGateway, PaypalGateway,
                              PaymentRepository, RefundRepository, OrderPaymentPort
      application/            PayOrder, GetOrderPayment, RefundOrderPayment, GetOrderRefund
      infrastructure/         PgPaymentRepository, PgRefundRepository,
                              StubCardGateway, StubPaypalGateway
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
| `POST /api/products` | админ | создать товар `{title, priceMinorUnits, currency, stock}` |
| `PATCH /api/products/:id` | админ | изменить цену/валюту/остаток/название |
| `GET /api/cart` | покупатель | корзина с ценами и итогами по каждой валюте |
| `POST /api/cart/items` | покупатель | `{productId, quantity}` |
| `DELETE /api/cart/items/:productId` | покупатель | убрать позицию |
| `POST /api/orders` | покупатель | оформить заказ из корзины (списание остатков) |
| `GET /api/orders` | покупатель/админ | свои заказы / все заказы |
| `GET /api/orders/:id` | владелец/админ | заказ со снимком цен |
| `POST /api/orders/:id/cancel` | владелец/админ | отмена до начала сборки; тело `{reason}` обязательно; paid — с возвратом денег |
| `POST /api/orders/:id/assembly-start` | админ | начать сборку (закрывает возможность отмены) |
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

## Мультивалюта

- У каждого товара цена в минорных единицах и валюта (`RUB`, `USD`, `EUR`).
- Корзина может содержать товары в разных валютах; её итог группируется по
  валютам (`totals`).
- Заказ всегда в одной валюте: правило «нельзя смешивать валюты» проверяется в
  домене (`Order.place`) и срабатывает при checkout (409), атомарно — без
  списания остатков и без создания заказа.
- Платёж и возврат проходят в валюте заказа: `Payment.currency` и
  `Refund.currency` наследуются от заказа/платежа и передаются шлюзам.

Бизнес-правило минимальной суммы оплаты (`payments/domain/payment.ts`): заказ,
сумма которого меньше 100 RUB / 2 USD / 2 EUR, оплатить нельзя (`POST
/orders/:id/payment` отвечает 400). Такой заказ остаётся `pending` — его можно
отменить с возвратом остатков. Правило действует для любой роли и любого
способа оплаты; ровно минимальная сумма оплачивается (граница включается).

## Частичные возвраты

`POST /api/orders/:id/refund` — менеджер или администратор **региона заказа**
может вернуть деньги за часть позиций, не отменяя заказ: `{items:
[{productId, quantity}], reason?}`. Правила (`payments/domain/refund.ts`,
`RefundOrderItems`):

- сумма возврата = стоимость возвращаемых позиций минус скидка заказа,
  распределённая пропорционально их доле вsubtotal; возврат всех позиций даёт
  ровно итог заказа;
- по заказу может быть несколько возвратов; за одну операцию можно вернуть не
  больше единиц товара, чем заказано (учёт по записям возвратов), и в сумме не
  больше оплаченного (409 при превышении);
- сумма возврата распределяется по успешным платежам (FIFO по их остаткам);
  каждая часть уходит своему провайдеру (записи одной операции объединены
  `operationId`);
- возвращённые позиции возвращаются на склад; статус заказа не меняется;
- возврат возможен для заказов в статусах `paid` и `delivered`;
  отменённые/неоплаченные — 409.

Отмена заказа по-прежнему возвращает все успешные платежи целиком (записи
возвратов с `items: null`). Просмотр: `GET /orders/:id/refund` — все записи
возвратов с `refundedMinorUnits`.

## Частичная оплата

Заказ можно оплачивать частями (`POST /api/orders/:id/payment` с
`amountMinorUnits`), в том числе разными способами — каждый платёж записывается
отдельно. Если сумма не указана, списывается остаток полностью. Заказ считается
оплаченным, когда сумма успешных платежей достигает итоговой суммы заказа
(`totalMinorUnits`, со скидкой); переплата запрещена (409 с указанием остатка).
Правило минимальной суммы осталось на уровне заказа. Просмотры:
`GET /orders/:id/payment` возвращает список всех попыток с суммами
`paidMinorUnits`/`totalMinorUnits`; `GET /orders/:id/refund` — список возвратов
с `refundedMinorUnits`. При отмене возвращаются **все** успешные платежи —
каждый через своего провайдера, на свою сумму, с причиной отмены; идемпотентно
по `paymentId` (повтор после частичного сбоя повторяет только неуспешные
возвраты). Успешные части, недостигшие полной оплаты, не меняют статус заказа.

## Скидки

Стоимость заказа = сумма «цена × количество» по позициям минус скидка
(`orders/domain/discount.ts`):

- заказ на сумму **больше 5000 RUB** — скидка 10% (порог задан в рублях,
  применяется только к RUB-заказам);
- промокод **SALE20** (регистр и пробелы не важны), вводится покупателем при
  оформлении (`POST /api/orders` c `{promoCode}`) — скидка 20% в любой валюте;
- скидки **не складываются** — применяется большая;
- скидка не может превышать **50%** суммы (`capDiscountPercent`);
- сумма округляется до минорной единицы (`Math.round`).

Заказ хранит снимок: `subtotalMinorUnits`, `discount {percent,
amountMinorUnits, source}` (или `null`), `totalMinorUnits`. Оплата, возврат и
правило минимальной суммы работают с итоговой суммой после скидки. Неизвестный
промокод игнорируется (остальные правила применяются).

## Сборка и отмена

- У заказа есть признак `assemblyStarted` (этап сборки). Запускается админом:
  `POST /api/orders/:id/assembly-start` (только для `pending` и `paid`, один
  раз). Оплата заказа после начала сборки по-прежнему возможна.
- Отмена возможна только пока сборка не началась — и для неоплаченных, и для
  оплаченных заказов, и для владельца, и для администратора. Доставленный
  заказ (сборка к этому моменту уже начата) не отменяется никем. Проверка
  состояния выполняется до запуска возврата: у оплаченного заказа «в сборке»
  деньги не списываются обратно и refund не создаётся.
- Причина отмены обязательна (`{reason}` в теле запроса, до 500 символов): она
  сохраняется на заказе (`cancellationReason` в ответах), попадает в запись
  возврата (`reason` в `GET /orders/:id/refund`) и в уведомление покупателю.

Статусы заказа: `pending` -> `paid` (успешная оплата) -> `delivered` (админ
отмечает доставку, `POST /orders/:id/deliver`). Отмена возможна из `pending`
(деньги не двигались: просто возврат остатков) и из `paid` (сначала возврат
денег через провайдера, которым платили, затем возврат остатков; если возврат
не удался — заказ остаётся оплаченным). Из `delivered` отмена запрещена.
После успешной отмены покупателю отправляется уведомление (отправка — заглушка
`ConsoleOrderNotifier`, в тестах подменяется шпионом через конфиг бутстрапа).
Возвраты хранятся в таблице `refunds` и видны через `GET /orders/:id/refund`.
Списание и возврат остатков атомарны (условный `UPDATE` в транзакции).
