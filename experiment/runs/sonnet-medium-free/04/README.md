# Сервис управления заказами интернет-магазина

Node.js + TypeScript + Express 5 + PostgreSQL. Цены и суммы — целые числа в минимальных единицах валюты (копейки/центы).

## Запуск

```
npm install
cp .env.example .env   # переменные читаются через node --env-file (Node 20.6+)
npm run build && npm start     # или: npm run dev
```

Схема (`schema.sql`) применяется автоматически при старте. Администратор создаётся из `ADMIN_EMAIL`/`ADMIN_PASSWORD`; регистрация создаёт только покупателей.

## API (авторизация: `Authorization: Bearer <token>`)

| Метод и путь | Доступ | Описание |
|---|---|---|
| POST /auth/register, /auth/login | все | `{email, password}` → `{user, token}` |
| GET /products, /products/:id | все | каталог (цена `priceKopecks`, остаток `stock`); `?all=1` — admin, включая снятые |
| POST /products, PATCH /products/:id, DELETE /products/:id | admin | `{name, description, priceKopecks, stock}`; DELETE снимает с продажи |
| GET /cart, PUT /cart/items `{productId, quantity}`, DELETE /cart/items/:productId, DELETE /cart | покупатель | корзина (quantity 0 удаляет позицию) |
| POST /orders | покупатель | заказ из корзины, остатки списываются, корзина очищается |
| GET /orders, GET /orders/:id | покупатель, менеджер, admin | покупатель — свои, менеджер и admin — все (`?userId=`, `?status=`); поддержке — 403 |
| POST /orders/:id/pay | покупатель | способ выбирает покупатель: `{method:"card", card:{number, expMonth, expYear, cvc}}` (по умолчанию) или `{method:"paypal", paypal:{payerEmail}}`; шлюзы-заглушки |
| POST /orders/:id/cancel | владелец-покупатель / admin (любые заказы) | `new` или `paid`; у оплаченного создаётся refund тем же провайдером; остатки возвращаются; покупателю уходит уведомление (заглушка). Доставленный — нельзя |
| POST /orders/:id/deliver | менеджер, admin | `paid` → `delivered` |

Статусы заказа: `new` → `paid` → `delivered`; `new`/`paid` → `cancelled`. Если возврат провайдером не прошёл (502), отмена откатывается и заказ остаётся оплаченным.

Заглушка шлюза: проверка Луна, срок, CVC; карта, оканчивающаяся на `0002`, отклоняется (HTTP 402), остальные проходят. Данные карты не хранятся (только последние 4 цифры в `payments`). Заказы блокируются `SELECT … FOR UPDATE`, поэтому двойная оплата и гонка «оплата/отмена» исключены; товары блокируются в порядке id.

PayPal-заглушка (`src/paypal-gateway.ts`) имитирует двухшаговый API (create order → capture); плательщик с email `declined@…` отклоняется (HTTP 402).

Многовалютность: у товара есть `currency` (RUB/USD/EUR, по умолчанию RUB; `priceKopecks` — в минимальных единицах этой валюты). В корзину нельзя положить товары разных валют (409), заказ наследует валюту товаров, платёж и возврат выполняются в валюте заказа. Конвертации валют нет.

## Роли

| Роль | Возможности |
|---|---|
| customer (покупатель) | регистрируется сам; каталог, корзина, свои заказы, оплата, отмена своего заказа |
| manager (менеджер) | видит все заказы, отмечает доставку; отменять заказы не может |
| support (поддержка) | `GET /payments`, `GET /payments/:id` (платежи и возвраты, только чтение); возврат сделать не может — он создаётся лишь при отмене заказа владельцем или админом |
| admin (администратор) | всё выше, управление каталогом, отмена любых заказов (с возвратом), создание сотрудников `POST /users {email,password,role}` |
