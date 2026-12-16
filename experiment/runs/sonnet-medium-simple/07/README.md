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
- `POST /orders` `{promoCode?}` — оформить заказ из корзины (списывает остатки). Скидка: 10% при сумме больше 5000 RUB (100 USD / 100 EUR), 20% по промокоду `SALE20`; не складываются (берётся большая), максимум 50%. `total` — сумма после скидки, по ней идут оплата, возврат и проверка минимума
- Роли: `customer`, `manager`, `support`, `admin`. Назначает админ: `PUT /users/:id/role` `{role}`
- `GET /orders`, `GET /orders/:id` — покупатель и поддержка: только свои; менеджер и админ: все
- `GET /payments` — админ и поддержка (поддержка не может делать возврат)
- `POST /orders/:id/pay` — способ выбирает покупатель: `{method: "card", cardNumber}` (карта на `0000` отклоняется) или `{method: "paypal", paypalAccount}` (аккаунт на `declined...` отклоняется); оба шлюза — заглушки; заказ на сумму меньше 100 RUB / 2 USD / 2 EUR оплатить нельзя
- `POST /orders/:id/deliver` — админ, paid → delivered
- `POST /orders/:id/start-picking` — менеджер/админ, отмечает начало сборки (заказ new или paid)
- `POST /orders/:id/cancel` `{reason}` — свои заказы; админ — любые; только new или paid и пока сборка не начата; причина обязательна, попадает в возврат и уведомление; оплаченный возвращает деньги тем же провайдером, остатки возвращаются, покупателю уходит уведомление (заглушка)
