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
| POST | `/orders/:id/pay` | владелец/админ | оплата `{cardNumber}` (шлюз-заглушка) |
| POST | `/orders/:id/cancel` | владелец/админ | отмена неоплаченного, остатки на склад |

Платёжный шлюз — заглушка: карта из 16 цифр проходит, номер на `0000...` — отказ.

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

# оплата (заглушка)
curl -X POST localhost:3000/orders/1/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"cardNumber":"4111111111111111"}'

# отмена неоплаченного
curl -X POST localhost:3000/orders/2/cancel -H "Authorization: Bearer $TOKEN"

# заказы
curl localhost:3000/orders -H "Authorization: Bearer $TOKEN"
```
