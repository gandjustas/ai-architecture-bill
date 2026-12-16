# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Цены и суммы — в копейках.

## Запуск

```
npm install
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://user:pass@localhost:5432/shop JWT_SECRET=секрет \
ADMIN_EMAIL=admin@shop.local ADMIN_PASSWORD=пароль npm run dev
```

Администратор создаётся при старте из `ADMIN_EMAIL` / `ADMIN_PASSWORD`; регистрация создаёт только покупателей.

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
| GET /orders | вошедший | свои заказы (админ — все) |
| GET /orders/:id | владелец / админ | заказ |
| POST /orders/:id/pay `{method: "card", cardNumber}` или `{method: "paypal", paypalEmail}` | владелец | оплата картой или через PayPal |
| POST /orders/:id/cancel | владелец / админ | отмена заказа до доставки; оплаченному делается возврат тем же провайдером, остатки возвращаются, покупателю уходит уведомление |
| POST /orders/:id/deliver | админ | пометить оплаченный заказ доставленным (после этого отмена невозможна) |

Цены — в минорных единицах валюты товара (копейки, центы). В корзине и в заказе все товары должны быть в одной валюте; оплата и возврат идут в валюте заказа.

Статусы заказа: `new` → `paid` → `delivered`; `new` и `paid` можно отменить (`cancelled`). Уведомление — заглушка (пишет в лог).

Платёжный шлюз — заглушка: принимает любые 16 цифр, карта, заканчивающаяся на `0002`, отклоняется.
PayPal — тоже заглушка: принимает любой email, аккаунты вида `declined@...` отклоняются.
