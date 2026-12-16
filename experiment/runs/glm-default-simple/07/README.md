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

Роли (регистрация всегда создаёт покупателя; остальные выдаются вручную):

```bash
psql -d shop -c "UPDATE users SET role = 'admin'   WHERE email = 'ваш@email'"  # администратор
psql -d shop -c "UPDATE users SET role = 'manager' WHERE email = 'ваш@email'"  # менеджер
psql -d shop -c "UPDATE users SET role = 'support' WHERE email = 'ваш@email'"  # поддержка
```

- **покупатель** — свои корзина и заказы;
- **менеджер** — видит все заказы, отменяет только свои;
- **поддержка** — видит все платежи (`GET /payments`), возвратов не делает;
- **администратор** — каталог, доставка, отмена любых заказов.

## API

| Метод | Путь | Доступ | Что делает |
|---|---|---|---|
| POST | `/register` | все | регистрация `{email, password}` |
| POST | `/login` | все | вход, возвращает `{token}` (JWT на 7 дней) |
| GET | `/products` | все | каталог: id, name, price_kopecks, stock |
| POST | `/products` | админ | создать товар `{name, priceKopecks, stock, currency?}` (RUB/USD/EUR, по умолчанию RUB) |
| PATCH | `/products/:id` | админ | изменить `{priceKopecks?, stock?}` |
| GET | `/cart` | покупатель | своя корзина с суммой |
| POST | `/cart/items` | покупатель | добавить `{productId, qty}` |
| DELETE | `/cart/items/:productId` | покупатель | убрать из корзины |
| POST | `/orders` | покупатель | оформить заказ из корзины (списывает остатки, очищает корзину; валюта заказа = валюте корзины) |
| GET | `/orders` | все | покупатель и поддержка — свои, менеджер и админ — все |
| GET | `/payments` | поддержка/админ | все платежи: кто, сколько, чем платил, был ли возврат |
| POST | `/orders/:id/pay` | владелец/админ | оплата: `{method: "card", cardNumber}` или `{method: "paypal"}` |
| GET | `/paypal/approve` | все | страница-заглушка PayPal: одобрение платежа по ссылке |
| POST | `/orders/:id/deliver` | админ | пометить оплаченный заказ доставленным |
| POST | `/orders/:id/pick` | менеджер/админ | отметить начало сборки — после этого заказ не отменяется |
| POST | `/orders/:id/cancel` | владелец/админ | отмена `{reason}`: неоплаченный — просто, оплаченный — с возвратом; нельзя после начала сборки или доставки |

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

Способ выбирает покупатель, передавая `method` в `POST /orders/:id/pay`.

- `card` — шлюз-заглушка списывает сразу: карта из 16 цифр проходит, номер на `0000...` — отказ.
- `paypal` — свой API: сервис создаёт платёж и возвращает `approvalUrl` (ссылка на
  `GET /paypal/approve`). Переход по ссылке = одобрение, заказ становится `paid`;
  `?decline=1` — покупатель отказался, заказ остаётся `new`.

Заказ с неодобренным PayPal-платежом остаётся `new` — можно оплатить другим способом или
отменить. Чем оплачен заказ — поле `paid_with` (`card` / `paypal`).

Бизнес-правило: оплатить можно только заказ на сумму от 100 RUB (2 USD / 2 EUR) —
меньшая сумма отклоняется любым способом оплаты.

## Возвраты и уведомления

Оплаченный заказ можно отменить с возвратом денег, пока не началась сборка: деньги
возвращаются тем же провайдером, которым платили (заглушки `refundCard` / `refundPaypal`),
запись о возврате с причиной сохраняется в таблице `refunds`, остатки возвращаются на
склад, покупателю уходит уведомление с причиной (тоже заглушка — пишется в консоль).
Причину (`reason`) передаёт тот, кто отменяет, — без неё отмена отклоняется. Отменить
нельзя доставленный заказ и заказ с начатой сборкой (`POST /orders/:id/pick` — менеджер
или админ).

## Примеры (curl)

```bash
curl -X POST localhost:3000/register -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"123"}'
TOKEN=$(curl -s -X POST localhost:3000/login -H 'Content-Type: application/json' -d '{"email":"a@b.c","password":"123"}' | jq -r .token)
curl localhost:3000/products
curl -X POST localhost:3000/cart/items -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"productId":1,"qty":2}'
curl localhost:3000/cart -H "Authorization: Bearer $TOKEN"
curl -X POST localhost:3000/orders -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"promoCode":"SALE20"}'
curl -X POST localhost:3000/orders/1/pay -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"method":"card","cardNumber":"4111111111111111"}'
curl -X POST localhost:3000/orders/2/pay -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"method":"paypal"}'
# открываем approvalUrl из ответа (&decline=1 — отказ); заказ становится paid
curl -X POST localhost:3000/orders/1/pick -H "Authorization: Bearer $MANAGER_TOKEN"   # сборка началась — отменять нельзя
curl -X POST localhost:3000/orders/1/deliver -H "Authorization: Bearer $ADMIN_TOKEN"
curl -X POST localhost:3000/orders/2/cancel -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"reason":"передумал"}'   # неоплаченный
curl -X POST localhost:3000/orders/3/cancel -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"reason":"товар не нужен"}'   # оплаченный: возврат
curl localhost:3000/orders -H "Authorization: Bearer $TOKEN"

# менеджер видит все заказы, поддержка — все платежи
curl localhost:3000/orders -H "Authorization: Bearer $MANAGER_TOKEN"
curl localhost:3000/payments -H "Authorization: Bearer $SUPPORT_TOKEN"
```
