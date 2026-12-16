# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Гексагональная архитектура, цены — в копейках.

## Структура

```
src/
  shared/      shared kernel: ошибки, порты (Clock, IdGenerator, TransactionManager, события),
               инфраструктура: Database (pg + транзакции), шина событий, HTTP-хелперы
  users/       domain / application (use cases, ports, public-api) / infrastructure (pg, http, crypto)
  catalog/     то же: Product, остатки, ReserveStock/ReleaseStock
  orders/      Cart, Order, оформление/отмена/просмотр заказов
  payments/    Payment, Card, PayOrder, шлюз-заглушка
  main/        composition root (compose.ts), server.ts, migrate.ts
db/schema.sql
```

Правила зависимостей:
- `domain` и `application` не импортируют express, pg и другие библиотеки (только соседние слои своего контекста и shared/domain).
- Репозитории — интерфейсы в `application/ports`, реализации `Pg*Repository` — в `infrastructure/pg`.
- Контроллеры (`infrastructure/http/*Router.ts`) вызывают только use cases.
- Контексты общаются так:
  - `orders → catalog`: порт `CatalogPort` в orders, адаптер `CatalogAdapter` вызывает `CatalogApi` (public-api catalog);
  - `payments → orders`: порт `OrderPort`, адаптер `OrderAdapter` вызывает `OrdersApi`;
  - `payments → orders` (результат): событие `payments.payment-succeeded` через шину; orders переводит заказ в `paid`;
  - аутентификация: `UsersApi.authenticate` используется HTTP-middleware.
- Таблицы контекстов не связаны внешними ключами между контекстами.

## Запуск

```
cp .env.example .env   # задать переменные окружения
npm install
npm run build && npm start
```
Схема БД применяется при старте. Если заданы `ADMIN_EMAIL`/`ADMIN_PASSWORD` — создаётся администратор.

## API

Авторизация: `Authorization: Bearer <token>`.

| Метод | Путь | Описание |
|---|---|---|
| POST | /auth/register `{email,password}` | регистрация покупателя |
| POST | /auth/login | вход, возвращает `token` |
| POST | /auth/staff | (admin) `{email,password,role}` - создать manager/support/admin |
| GET | /payments | свои платежи; support и admin видят все |
| POST | /orders/:id/refund `{reason}` | (admin) ручной возврат платежа; support возврат делать не может |
| GET | /products, /products/:id | каталог |
| POST | /products | (admin) `{name,description?,priceKopecks,currency?,stock}`, currency: RUB (по умолчанию), USD, EUR |
| PATCH | /products/:id | (admin) изменение цены/остатка/названия |
| GET | /cart | корзина |
| POST | /cart/items `{productId,quantity}` | добавить |
| DELETE | /cart/items/:productId[?quantity=n] | убрать |
| POST | /orders `{promoCode?}` | оформить заказ из корзины (списание остатков, скидка, атомарно) |
| GET | /orders, /orders/:id | свои заказы; администратор видит все |
| POST | /orders/:id/pay (+`amountKopecks?` для частичной оплаты) | оплата; способ выбирает покупатель: `{method:"card",card:{number,expMonth,expYear,cvc}}` или `{method:"paypal",paypal:{payerEmail}}` |
| POST | /orders/:id/cancel `{reason}` | отмена, пока не начата сборка (оплаченный и неоплаченный): остатки возвращаются, оплаченный - возврат тем же провайдером; причина обязательна и попадает в возврат и уведомление |
| POST | /orders/:id/start-assembly | (manager/admin) начать сборку; после этого отмена невозможна |
| POST | /orders/:id/deliver | (admin) статус «доставлен»; после него отмена невозможна |

Способы оплаты — стратегии `PaymentMethodProcessor` (`payments/application/methods`), каждая со своим портом шлюза: `CardPaymentGateway` (charge) и `PayPalGateway` (createOrder + captureOrder). Новый способ = новый процессор + адаптер, `PayOrder` не меняется. PayPal-заглушка отклоняет плательщиков с email, начинающимся на `decline`.

Карточная заглушка: карта должна проходить проверку Луна; карты, оканчивающиеся на `0002`, отклоняются, остальные принимаются. Полный номер карты не хранится.

## Замечания

- Оформление и отмена выполняются в одной транзакции БД; остатки блокируются `SELECT ... FOR UPDATE` (в едином порядке id).
- Событие об оплате обрабатывается синхронно в шине в памяти. При гонке «оплата ∥ отмена» заказ защищён блокировкой строки: отменённый заказ не станет оплаченным (в продакшене нужен возврат платежа/outbox).

## Отмена и возврат

`orders` отменяет заказ и возвращает остатки в одной транзакции, затем публикует `orders.order-cancelled`. `payments` подписан на событие и, если заказ был оплачен, вызывает `refund` у процессора способа исходного платежа (карта - `CardPaymentGateway.refund`, PayPal - `PayPalGateway.refundCapture`), пишет запись в `refunds` и публикует `payments.payment-refunded`; `orders` по нему уведомляет покупателя. Неудачный возврат сохраняется со статусом `failed`. Возврат идемпотентен.

## Валюты

У товара есть валюта (`RUB`/`USD`/`EUR`, не меняется после создания); `priceKopecks` - сумма в минорных единицах этой валюты. В корзину нельзя добавить товар в другой валюте (409), доменное правило `Order.place` дополнительно запрещает смешивание при оформлении. Валюта фиксируется в заказе и передаётся платёжным шлюзам (оплата, возврат) и в событие `payments.payment-refunded`.

## Роли

| Роль | Возможности |
|---|---|
| customer | каталог, корзина, свои заказы и платежи, оплата, отмена своего неоплаченного/оплаченного заказа до доставки |
| manager | видит все заказы (только чтение) |
| support | видит все платежи, возврат делать не может |
| admin | всё: управление каталогом, отмена любых заказов, доставка, ручной возврат, создание сотрудников |

Правила - в `orders/domain/policy.ts` и `payments/domain/policy.ts`, проверяются в use cases (не в контроллерах). Автоматический возврат при отмене заказа выполняется системой по событию и не зависит от роли.

## Минимальная сумма оплаты

Заказ нельзя оплатить, если сумма меньше 100 руб. (2 USD, 2 EUR) - правило в `payments/domain/minimumAmount.ts`, проверяется в `PayOrder` до обращения к шлюзу. Такой заказ можно отменить.

## Правила отмены

Отмена возможна, пока заказ не доставлен и сборка не начата (`Order.startAssembly`, `Order.cancel` в домене); правило одинаково для оплаченных и неоплаченных заказов. Причина отмены обязательна, сохраняется в заказе (`cancellation_reason`), передаётся в `orders.order-cancelled` -> возврат (`refunds.cancellation_reason`) -> `payments.payment-refunded` -> уведомления.

## Скидки

Сумма заказа = сумма позиций - скидка (`orders/domain/pricing.ts`, считается в `Order.place`, хранится в заказе: `discount_kopecks`, `promo_code`, `total_kopecks` - уже после скидки). Правила: сумма больше 5000 руб. (для USD/EUR - 100, тот же курс, что в правиле минимальной суммы) - 10%; промокод `SALE20` (поле `promoCode` в `POST /orders`) - 20%; скидки не складываются - берётся большая; скидка не больше 50%; округление вниз; неизвестный промокод - 400. Оплата, возврат, правило минимальной суммы и события работают с суммой после скидки.

## Оплата частями

Заказ можно оплачивать несколькими платежами, в том числе разными способами: в `POST /orders/:id/pay` необязательное `amountKopecks` (по умолчанию - весь остаток). Заказ становится `paid`, когда сумма успешных платежей достигает суммы заказа (после скидки) - тогда публикуется `payments.payment-succeeded`. Переплата запрещена (409). Платежи по одному заказу сериализуются advisory-блокировкой в транзакции. Правило минимальной суммы относится к сумме заказа. При отмене возвращаются все успешные платежи (в том числе по частично оплаченному заказу): каждый через своего провайдера, одно итоговое уведомление.
