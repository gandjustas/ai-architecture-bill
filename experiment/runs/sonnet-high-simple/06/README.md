# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Цены и суммы — в копейках.

## Запуск

```
npm install
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://user:pass@localhost:5432/shop JWT_SECRET=секрет \
ADMIN_EMAIL=admin@shop.local ADMIN_PASSWORD=пароль npm run dev
```

Администратор создаётся при старте из `ADMIN_EMAIL` / `ADMIN_PASSWORD`; регистрация создаёт только покупателей. Роли `manager` и `support` администратор назначает через `PUT /users/:id/role`.

Роли: `buyer` — видит только свои заказы; `manager` — видит все заказы и платежи; `support` — видит платежи, но не может делать возврат; `admin` — всё, включая отмену любых заказов.

## API

Авторизация: заголовок `Authorization: Bearer <token>`.

| Метод и путь | Кто | Описание |
|---|---|---|
| POST /auth/register `{email, password}` | все | регистрация покупателя, возвращает токен |
| POST /auth/login `{email, password}` | все | вход, возвращает токен |
| GET /products, GET /products/:id | все | каталог |
| POST /products `{name, priceKopecks, currency, stock}` | админ | создать товар (`currency`: RUB, USD или EUR) |
| PUT /products/:id `{name, priceKopecks, currency, stock}` | админ | изменить товар |
| GET /cart | вошедший | корзина |
| PUT /cart/items `{productId, quantity}` | вошедший | задать количество (0 — убрать) |
| DELETE /cart | вошедший | очистить корзину |
| POST /orders | вошедший | оформить заказ из корзины, остатки списываются |
| GET /orders | вошедший | свои заказы (менеджер и админ — все) |
| GET /orders/:id | владелец / менеджер / админ | заказ |
| GET /payments | поддержка / менеджер / админ | платежи и возвраты по заказам (только чтение) |
| PUT /users/:id/role `{role}` | админ | назначить роль: buyer, manager, support, admin |
| POST /orders/:id/pay `{method: "card", cardNumber}` или `{method: "paypal", paypalEmail}` | владелец | оплата картой или через PayPal |
| POST /orders/:id/cancel `{reason}` | владелец / админ (любые заказы) | отмена заказа, пока сборка не начата; оплаченному делается возврат тем же провайдером (поддержке нельзя), остатки возвращаются, причина идёт в возврат и в уведомление покупателю |
| POST /orders/:id/start-assembly | менеджер / админ | начать сборку заказа (после этого отмена невозможна) |
| POST /orders/:id/deliver | админ | пометить оплаченный заказ доставленным (после этого отмена невозможна) |

Цены — в минорных единицах валюты товара (копейки, центы). В корзине и в заказе все товары должны быть в одной валюте; оплата и возврат идут в валюте заказа.

Заказ на сумму меньше 100 RUB, 2 USD или 2 EUR оплатить нельзя (ответ 422); отменить такой заказ можно.

Статусы заказа: `new` → `paid` → `delivered`; `new` и `paid` можно отменить (`cancelled`), но только пока не начата сборка (`assembly_started`). Уведомление — заглушка (пишет в лог).

Платёжный шлюз — заглушка: принимает любые 16 цифр, карта, заканчивающаяся на `0002`, отклоняется.
PayPal — тоже заглушка: принимает любой email, аккаунты вида `declined@...` отклоняются.
