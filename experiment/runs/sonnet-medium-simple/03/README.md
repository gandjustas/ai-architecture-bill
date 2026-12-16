# Заказы интернет-магазина

Node.js + TypeScript + Express + PostgreSQL. Цены — в копейках.

## Запуск

1. Создать БД и применить `schema.sql`.
2. Переменные окружения: `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL` (email, который при регистрации станет администратором), `PORT`.
3. `npm install`, затем `npm run dev` (или `npm run build && npm start`).

## API

Авторизация: заголовок `Authorization: Bearer <token>`.

- `POST /register` `{email, password}`; `POST /login` → `{token}`
- `GET /products`; `POST /products`, `PUT /products/:id` `{name, price, currency, stock}` — админ; `currency`: RUB (по умолчанию), USD, EUR; цена в минимальных единицах валюты (копейки/центы)
- В корзине и заказе нельзя смешивать валюты; оплата и возврат идут в валюте заказа
- `GET /cart`; `PUT /cart/items` `{productId, quantity}` (0 — удалить); `DELETE /cart`
- `POST /orders` — оформить заказ из корзины (списывает остатки)
- `GET /orders`, `GET /orders/:id` — свои (админ: все)
- `POST /orders/:id/pay` — способ выбирает покупатель: `{method: "card", cardNumber}` (карта на `0000` отклоняется) или `{method: "paypal", paypalAccount}` (аккаунт на `declined...` отклоняется); оба шлюза — заглушки
- `POST /orders/:id/deliver` — админ, paid → delivered
- `POST /orders/:id/cancel` — new или paid (доставленный нельзя); оплаченный возвращает деньги тем же провайдером, остатки возвращаются, покупателю уходит уведомление (заглушка)
