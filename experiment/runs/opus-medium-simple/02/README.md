# Сервис заказов интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Все цены и суммы — в копейках.

## Запуск

```
npm install
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://user:pass@localhost/shop npm run dev
```

Администратор назначается вручную:

```
UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
```

## API

Авторизация: заголовок `Authorization: Bearer <token>` (токен из `/login`).

| Метод | Путь | Кто | Тело |
|---|---|---|---|
| POST | /register | все | `{email, password}` |
| POST | /login | все | `{email, password}` → `{token}` |
| GET | /products | все | |
| POST | /products | админ | `{name, price, stock}` |
| PUT | /products/:id | админ | `{name, price, stock}` |
| GET | /cart | покупатель | |
| PUT | /cart/:productId | покупатель | `{quantity}` (0 — удалить) |
| POST | /orders | покупатель | оформить заказ из корзины |
| GET | /orders | все | свои заказы; админ — все |
| GET | /orders/:id | владелец / админ | |
| POST | /orders/:id/pay | владелец | `{method: "card", cardNumber}` (16 цифр; на `0000` — отказ) или `{method: "paypal", paypalEmail}` (на `@declined.test` — отказ) |
| POST | /orders/:id/cancel | владелец / админ | до доставки; оплаченный — с возвратом денег тем же способом, уведомление покупателю |
| POST | /orders/:id/deliver | админ | оплаченный заказ → доставлен |
