# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Вся логика в одном файле `src/index.ts`,
SQL — прямо в маршрутах, без слоёв и абстракций. Цены — целые числа в минимальных
единицах валюты: копейки для RUB, центы для USD/EUR.

## Статусы заказа

- `new` — оформлен, не оплачен (можно оплатить или отменить)
- `paid` — оплачен (можно доставить или отменить с возвратом денег)
- `delivered` — доставлен (отменить нельзя)
- `cancelled` — отменён, остатки на складе; за оплаченный сделан возврат денег

Сборка: менеджер или админ помечает заказ через `POST /orders/:id/pick`. После начала
сборки заказ нельзя отменить — ни оплаченный, ни неоплаченный.

## Запуск

```bash
createdb shop
psql -d shop -f db.sql
cp .env.example .env   # при необходимости поправьте DATABASE_URL
npm install
npm run dev            # или: npm run build && npm start
```

Регион: у каждого пользователя есть свой регион (покупатель указывает его при регистрации,
персоналу — при выдаче роли). Менеджер и администратор видят и могут отменять только
заказы своего региона, поддержка видит платежи только заказов своего региона,
покупатель — только свои заказы. Регион доставки у заказа берётся из адреса доставки,
который покупатель указывает при оформлении.

Роли (регистрация всегда создаёт покупателя; персоналу роль и регион выдаются вручную):

```bash
psql -d shop -c "UPDATE users SET role = 'admin',   region = 'Москва' WHERE email = 'ваш@email'"  # администратор
psql -d shop -c "UPDATE users SET role = 'manager', region = 'Москва' WHERE email = 'ваш@email'"  # менеджер
psql -d shop -c "UPDATE users SET role = 'support', region = 'Москва' WHERE email = 'ваш@email'"  # поддержка
```

- **покупатель** — свои корзина и заказы;
- **менеджер** — заказы своего региона: видит и может отменять;
- **поддержка** — платежи заказов своего региона (`GET /payments`), возвратов не делает;
- **администратор** — каталог и доставка; заказы своего региона: видит и может отменять,
  платежи — все.

## API

| Метод | Путь | Доступ | Что делает |
|---|---|---|---|
| POST | `/register` | все | регистрация `{email, password, region}` |
| POST | `/login` | все | вход, возвращает `{token}` (JWT на 7 дней) |
| GET | `/products` | все | каталог: id, name, price_kopecks, stock |
| POST | `/products` | админ | создать товар `{name, priceKopecks, stock, currency?}` (RUB/USD/EUR, по умолчанию RUB) |
| PATCH | `/products/:id` | админ | изменить `{priceKopecks?, stock?}` |
| GET | `/cart` | покупатель | своя корзина с суммой |
| POST | `/cart/items` | покупатель | добавить `{productId, qty}` |
| DELETE | `/cart/items/:productId` | покупатель | убрать из корзины |
| POST | `/orders` | покупатель | оформить заказ из корзины: списывает остатки, очищает корзину; передаются `address` и `region` доставки |
| GET | `/orders` | все | покупатель и поддержка — свои; менеджер и админ — заказы своего региона |
| GET | `/payments` | поддержка/админ | платежи: админ — все, поддержка — заказов своего региона; сумма, провайдер, статус (`pending`/`succeeded`/`refunded`) |
| POST | `/orders/:id/pay` | владелец/админ | оплата частями: `{method: "card", cardNumber}` или `{method: "paypal"}`, `amountKopecks?` — сумма части; переплата запрещена |
| GET | `/paypal/approve` | все | страница-заглушка PayPal: одобрение платежа по ссылке |
| POST | `/orders/:id/deliver` | админ | пометить оплаченный заказ доставленным |
| POST | `/orders/:id/pick` | менеджер/админ | отметить начало сборки — после этого заказ не отменяется |
| POST | `/orders/:id/cancel` | владелец/админ | отмена `{reason}`: неоплаченный — просто, оплаченный — с возвратом; нельзя после начала сборки или доставки |
| POST | `/orders/:id/refund` | менеджер/админ | возврат за часть позиций: `{items: [{productId, qty}], reason}` — без отмены заказа, с учётом скидки |

## Валюты

Валюта есть у товара (`currency`: RUB / USD / EUR) и у заказа. В корзине и в заказе нельзя
смешивать разные валюты: добавление товара в чужой валюте отклоняется, при оформлении
заказа его валюта берётся из корзины. Платёж и возврат денег проходят в валюте заказа.

## Скидки

Считаются при оформлении заказа (`POST /orders`, необязательный параметр `promoCode`):

- сумма позиций больше 5000 RUB — скидка 10% (для заказов в другой валюте не действует);
- промокод `SALE20` — скидка 20% (в любой валюте);
- скидки не складываются — применяется большая, но не более 50% суммы.

В `orders.total_kopecks` сохраняется сумма уже со скидкой, поэтому оплата, возврат
и минимальная сумма оплаты (100 RUB / 2 USD / 2 EUR) работают с суммой после скидки.

## Оплата

Способ и сумму части выбирает покупатель: `method` (`card` / `paypal`) и необязательный
`amountKopecks` в `POST /orders/:id/pay` (по умолчанию — весь остаток к оплате). Платежи
хранятся в таблице `payments`; заказ становится `paid`, когда сумма успешных платежей
достигает суммы заказа. Переплата запрещена: платёж не может превышать остаток. Способы
можно смешивать — часть картой, часть PayPal.

- `card` — шлюз-заглушка списывает сразу: карта из 16 цифр проходит, номер на `0000...` — отказ.
- `paypal` — свой API: создаётся платёж со статусом `pending` и возвращается `approvalUrl`
  (ссылка на `GET /paypal/approve`). Переход по ссылке — платёж становится `succeeded`;
  `?decline=1` — платёж удаляется, заказ остаётся `new`.

Заказ с неодобренным PayPal-платежом остаётся `new` — можно оплатить другим способом или
отменить (неодобренный платёж при отмене удаляется).

Бизнес-правило: оплатить можно только заказ на сумму от 100 RUB (2 USD / 2 EUR) —
меньшая сумма отклоняется любым способом оплаты.

## Возвраты и уведомления

Оплаченный (даже частично) заказ можно отменить с возвратом денег, пока не началась
сборка: возвращаются все успешные платежи, каждый — тем же провайдером, которым
платили (заглушки `refundCard` / `refundPaypal`), записи с причиной сохраняются
в таблице `refunds`, остатки возвращаются на склад, покупателю уходит уведомление
с причиной (тоже заглушка — пишется в консоль).
Причину (`reason`) передаёт тот, кто отменяет, — без неё отмена отклоняется. Отменить
нельзя доставленный заказ и заказ с начатой сборкой (`POST /orders/:id/pick` — менеджер
или админ).

Частичный возврат без отмены: `POST /orders/:id/refund` (менеджер или админ своего
региона) возвращает деньги за указанные позиции — `{items: [{productId, qty}], reason}`.
Сумма считается по позициям пропорционально со скидкой заказа, распределяется по
успешным платежам (из каждого не больше его суммы), суммарные возвраты не превышают
оплаченное. Возвращённые позиции возвращаются на склад (учёт в `order_items.refunded_qty`).

## Примеры (curl)

```bash
curl -X POST localhost:3000/register -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"123","region":"Москва"}'
TOKEN=$(curl -s -X POST localhost:3000/login -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"123"}' | jq -r .token)
curl localhost:3000/products
curl -X POST localhost:3000/cart/items -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"productId":1,"qty":2}'
curl localhost:3000/cart -H "Authorization: Bearer $TOKEN"
curl -X POST localhost:3000/orders -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"promoCode":"SALE20","address":"г. Москва, ул. Тверская 1","region":"Москва"}'
curl -X POST localhost:3000/orders/1/pay -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"method":"card","cardNumber":"4111111111111111","amountKopecks":5000}'
curl -X POST localhost:3000/orders/1/pay -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"method":"paypal"}'   # остаток — PayPal-платежом
# открываем approvalUrl из ответа (&decline=1 — отказ); заказ становится paid
curl -X POST localhost:3000/orders/1/pick -H "Authorization: Bearer $MANAGER_TOKEN"   # сборка началась — отменять нельзя
curl -X POST localhost:3000/orders/1/deliver -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST localhost:3000/orders/2/cancel -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"reason":"передумал"}'   # неоплаченный
curl -X POST localhost:3000/orders/3/cancel -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"reason":"товар не нужен"}'   # оплаченный: возврат
curl -X POST localhost:3000/orders/3/refund -H "Authorization: Bearer $MANAGER_TOKEN" -H 'Content-Type: application/json' -d '{"items":[{"productId":1,"qty":1}],"reason":"брак"}'   # частичный возврат без отмены
curl localhost:3000/orders -H "Authorization: Bearer $TOKEN"

# менеджер видит заказы своего региона, поддержка — платежи своего региона
curl localhost:3000/orders -H "Authorization: Bearer $MANAGER_TOKEN"
curl localhost:3000/payments -H "Authorization: Bearer $SUPPORT_TOKEN"
```
