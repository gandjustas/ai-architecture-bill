# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Вся логика в одном файле `src/index.ts`,
SQL-запросы лежат прямо в маршрутах, без слоёв и абстракций.

Цены и суммы везде хранятся в **копейках** (integer).

## Статусы заказа

- `new` — оформлен, не оплачен (можно оплатить или отменить)
- `paid` — оплачен
- `cancelled` — отменён, остатки возвращены на склад

## Запуск

1. Нужен запущенный PostgreSQL. Создайте базу `shop` и выполните схему:

   ```bash
   createdb shop
   psql -d shop -f db.sql
   ```

2. Скопируйте `.env.example` в `.env` (или задайте `DATABASE_URL` иначе).
3. Установите зависимости и запустите:

   ```bash
   npm install
   npm run dev
   ```

   Сборка без ts-node: `npm run build && npm start`.

## Как сделать администратора

Регистрация всегда создаёт покупателя. Роль выдаётся вручную:

```bash
psql -d shop -c "UPDATE users SET role = 'admin' WHERE email = 'ваш@email'"
```

## API

| Метод | Путь | Доступ | Что делает |
|---|---|---|---|
| POST | `/register` | все | регистрация `{email, password}` |
| POST | `/login` | все | вход, возвращает `{token}` (JWT на 7 дней) |
| GET | `/products` | все | каталог: id, name, price_kopecks, stock |
| POST | `/products` | админ | создать товар `{name, priceKopecks, stock}` |
| PATCH | `/products/:id` | админ | изменить `{priceKopecks?, stock?}` |
| GET | `/cart` | покупатель | своя корзина с суммой |
| POST | `/cart/items` | покупатель | добавить `{productId, qty}` |
| DELETE | `/cart/items/:productId` | покупатель | убрать из корзины |
| POST | `/orders` | покупатель | оформить заказ из корзины (списывает остатки, очищает корзину) |
| GET | `/orders` | покупатель/админ | покупатель — свои, админ — все |
| POST | `/orders/:id/pay` | владелец/админ | оплата, способ выбирает покупатель: `{method: "card", cardNumber}` или `{method: "paypal"}` |
| GET | `/paypal/approve` | все | страница-заглушка PayPal: покупатель одобряет платёж по ссылке |
| POST | `/orders/:id/cancel` | владелец/админ | отмена неоплаченного, остатки на склад |

Способ оплаты выбирает покупатель, передавая `method` в `POST /orders/:id/pay`:

- `card` — карточный шлюз-заглушка списывает деньги сразу: карта из 16 цифр проходит, номер на `0000...` — отказ;
- `paypal` — у PayPal свой API: сервис создаёт платёж и возвращает `approvalUrl` — ссылку на «страницу PayPal» (`GET /paypal/approve`). Переход по ссылке = одобрение, заказ становится оплаченным; `?decline=1` — покупатель отказался, заказ остаётся неоплаченным.

Заказ, чей PayPal-платёж ещё не одобрен, остаётся в статусе `new` — его можно оплатить другим способом или отменить. Чем оплачен заказ, видно в поле `paid_with` (`card` / `paypal`).

## Примеры (curl)

```bash
# регистрация и вход
curl -X POST localhost:3000/register -H 'Content-Type: application/json' \
  -d '{"email":"a@b.c","password":"123"}'

TOKEN=$(curl -s -X POST localhost:3000/login -H 'Content-Type: application/json' \
  -d '{"email":"a@b.c","password":"123"}' | jq -r .token)

# каталог (несколько товаров уже добавлены в db.sql)
curl localhost:3000/products

# корзина -> заказ
curl -X POST localhost:3000/cart/items -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"productId":1,"qty":2}'
curl localhost:3000/cart -H "Authorization: Bearer $TOKEN"
curl -X POST localhost:3000/orders -H "Authorization: Bearer $TOKEN"

# оплата картой
curl -X POST localhost:3000/orders/1/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"method":"card","cardNumber":"4111111111111111"}'

# оплата через PayPal: получаем ссылку одобрения
curl -X POST localhost:3000/orders/2/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"method":"paypal"}'

# открываем approvalUrl из ответа — платёж одобрен, заказ оплачен
# (добавьте к ссылке &decline=1 — покупатель откажется, заказ останется неоплаченным)

# отмена неоплаченного
curl -X POST localhost:3000/orders/2/cancel -H "Authorization: Bearer $TOKEN"

# заказы
curl localhost:3000/orders -H "Authorization: Bearer $TOKEN"
```
