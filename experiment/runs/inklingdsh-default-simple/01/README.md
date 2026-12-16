# Orders service

Управление заказами интернет-магазина. Node.js + TypeScript + Express + PostgreSQL. Цены хранятся в копейках (`price_kopecks`).

## Запуск

```bash
cp .env.example .env   # заполнить DATABASE_URL, JWT_SECRET
npm install
npm run dev            # или: npm run build && npm start
```

Переменные окружения: `DATABASE_URL`, `JWT_SECRET`, `PORT` (по умолчанию 3000).

Схема таблиц создаётся автоматически при старте.

Создание администратора:

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=secret npm run seed
```

## Роли

- `buyer` — покупатель (по умолчанию при регистрации)
- `admin` — администратор (создаётся seed-скриптом)

## API

Все запросы с авторизацией — заголовок `Authorization: Bearer <token>`.

| Метод | Путь | Роль | Описание |
|-------|------|------|----------|
| POST | /auth/register {email, password} | — | регистрация (buyer) |
| POST | /auth/login {email, password} | — | вход, возвращает token |
| GET | /products | — | список товаров |
| POST | /products {name, price_kopecks, stock} | admin | создать товар |
| GET | /cart | — | корзина |
| POST | /cart {product_id, qty} | — | добавить/увеличить позицию |
| DELETE | /cart/:id | — | убрать позицию |
| POST | /orders | — | оформить заказ из корзины (списывает остатки, статус pending) |
| POST | /orders/:id/pay {method, card_number} | — | оплатить картой (заглушка шлюза) |
| POST | /orders/:id/pay {method: 'paypal', paypal_email} | — | оплатить через PayPal (заглушка, свой API) |
| POST | /orders/:id/cancel | — | отменить pending-заказ (возвращает остатки) |
| GET | /orders | — | свои заказы; у admin — все |
| GET | /orders/:id | — | детали заказа (со своими товарами) |

## Замечания

- Оплата — заглушки. Карта: принимает любой `card_number`, всегда успешна. PayPal: заглушка со своим API-подобием (двухшаговый create → capture, как реальный PayPal v2), тоже всегда успешна.
- Способ оплаты выбирает покупатель в теле запроса pay: `method: 'card'` (+ `card_number`) или `method: 'paypal'` (+ `paypal_email`). Способ сохраняется в заказе (`payment_method`).
- Заказ можно отменить только в статусе `pending` (до оплаты).
- При создании заказа списание остатка и создание заказа — в одной транзакции.
