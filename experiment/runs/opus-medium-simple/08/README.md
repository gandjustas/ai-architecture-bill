# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Все цены и суммы — в минимальных единицах валюты (копейки, центы).
Валюты: RUB, USD, EUR. В корзине и заказе — товары одной валюты; оплата и возврат идут в валюте заказа.
Оплатить можно только заказ на сумму от 100 RUB / 2 USD / 2 EUR.

Скидки (не складываются, берётся большая, максимум 50%):
- сумма больше 5000 RUB / 100 USD / 100 EUR — 10%;
- промокод `SALE20` при оформлении — 20%.

Оплата, возврат и минимальная сумма считаются от суммы после скидки (`total`).

## Запуск

```
npm install
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://user:pass@localhost/shop npm run dev
```

Роли: `customer` (по умолчанию), `manager`, `support`, `admin`. Назначаются вручную:

```
UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
```

- покупатель видит и отменяет только свои заказы;
- менеджер видит все заказы;
- поддержка видит платежи (`GET /payments`), но не может отменять заказы и делать возвраты;
- администратор видит всё и может отменить любой заказ.

## API

Авторизация: заголовок `Authorization: Bearer <token>` (токен из `/login`).

| Метод | Путь | Кто | Тело |
|---|---|---|---|
| POST | /register | все | `{email, password}` |
| POST | /login | все | `{email, password}` → `{token}` |
| GET | /products | все | |
| POST | /products | админ | `{name, price, currency, stock}` |
| PUT | /products/:id | админ | `{name, price, currency, stock}` |
| GET | /cart | покупатель | |
| PUT | /cart/:productId | покупатель | `{quantity}` (0 — удалить) |
| POST | /orders | покупатель | оформить заказ из корзины, `{promoCode?}` |
| GET | /orders | все | свои заказы; менеджер и админ — все |
| GET | /orders/:id | владелец / менеджер / админ | |
| GET | /payments | поддержка / админ | только просмотр |
| POST | /orders/:id/pay | владелец | `{method: "card", cardNumber, amount?}` (16 цифр; на `0000` — отказ) или `{method: "paypal", paypalEmail, amount?}` (на `@declined.test` — отказ). Можно платить частями и разными способами; без `amount` оплачивается остаток; переплата запрещена |
| POST | /orders/:id/cancel | владелец / админ | `{reason}`; только до начала сборки; все успешные платежи возвращаются тем же способом, каким прошли; причина уходит в возврат и уведомление |
| POST | /orders/:id/start-assembly | менеджер / админ | отметить начало сборки |
| POST | /orders/:id/deliver | админ | оплаченный заказ → доставлен |
