# Orders service

Управление заказами интернет-магазина. Node.js + TypeScript + Express + PostgreSQL. Цены хранятся в копейках (`price_kopecks`) и привязаны к валюте (RUB, USD, EUR).

## Запуск

```bash
cp .env.example .env   # заполнить DATABASE_URL, JWT_SECRET
npm install
npm run dev            # или: npm run build && npm start
```

Переменные окружения: `DATABASE_URL`, `JWT_SECRET`, `PORT` (по умолчанию 3000).

Схема таблиц создаётся автоматически при старте.

Создание менеджеров и поддержки (вместе с администратором):

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=secret \
MANAGER_EMAIL=manager@example.com MANAGER_PASSWORD=secret \
SUPPORT_EMAIL=support@example.com SUPPORT_PASSWORD=secret \
npm run seed
```

## Роли

- `buyer` — покупатель (по умолчанию при регистрации): видит только свои заказы; оплачивает и отменяет свои заказы.
- `manager` — видит все заказы; ничего не делает (read-only).
- `admin` — всё: видит все заказы, отменяет любые, выставляет «доставлен», создаёт товары.
- `support` — видит все заказы и платежи; не может делать возврат (и не может отменять/доставлять).

## API

Все запросы с авторизацией — заголовок `Authorization: Bearer <token>`.

| Метод | Путь | Роль | Описание |
|-------|------|------|----------|
| POST | /auth/register {email, password} | — | регистрация (buyer) |
| POST | /auth/login {email, password} | — | вход, возвращает token |
| GET | /products | — | список товаров |
| POST | /products {name, price_kopecks, stock, currency} | admin | создать товар (currency: RUB, USD или EUR, по умолчанию RUB) |
| GET | /cart | — | корзина |
| POST | /cart {product_id, qty} | — | добавить/увеличить позицию |
| DELETE | /cart/:id | — | убрать позицию |
| POST | /orders | — | оформить заказ из корзины (списывает остатки, статус pending) |
| POST | /orders/:id/pay {method, card_number} | buyer (свои), admin | оплатить картой (заглушка шлюза) |
| POST | /orders/:id/pay {method: 'paypal', paypal_email} | buyer (свои), admin | оплатить через PayPal (заглушка, свой API) |
| POST | /orders/:id/deliver | admin | выставить статус «доставлен» (только paid) |
| POST | /orders/:id/build-start | manager, admin | выставить «сборка начата» (pending/paid) |
| POST | /orders/:id/cancel {reason} | buyer (свои), admin | отменить pending/paid-заказ (только если сборка не начата; возвращает остатки; если оплачен — возврат через того же провайдера; покупателю отправляется уведомление — заглушка; причина отмены указывается в возврате и уведомлении) |
| GET | /orders | buyer (свои); manager/admin/support (все) | заказы |
| GET | /orders/:id | buyer (свои); manager/admin/support (все) | детали заказа (со своими товарами) |

## Замечания

- Оплата — заглушки. Карта: принимает любой `card_number`, всегда успешна. PayPal: заглушка со своим API-подобием (двухшаговый create → capture, как реальный PayPal v2), тоже всегда успешна.
- Способ оплаты выбирает покупатель в теле запроса pay: `method: 'card'` (+ `card_number`) или `method: 'paypal'` (+ `paypal_email`). Способ сохраняется в заказе (`payment_method`).
- Currency: RUB, USD, EUR. Цены товаров привязаны к валюте. В одном заказе нельзя смешивать товары в разных валютах — оформление заказа отклоняется (`400`).
- Платёж и возврат выполняются в валюте заказа (`orders.currency`, наследуется из товаров в корзине).
- Оплатить можно только заказы на минимум: 100 RUB (10 000 копеек), 2 USD, 2 EUR (200 копеек) — иначе 400.
- Статусы заказа: `pending` → `paid` → `delivered`; `pending`/`paid` → `cancelled`. Доставленный заказ отменить нельзя.
- Заказ можно отменить только пока сборка не началась (`build_started_at` не установлен). После старта сборки отменить нельзя — ни неоплаченный, ни оплаченный.
- При отмене обязательна причина (`reason`, 400 если не передана) — она указывается в возврате и в уведомлении покупателю.
- Отмена оплаченного заказа создаёт возврат через того же провайдера (карта/PayPal), остатки возвращаются на склад, покупателю отправляется уведомление (заглушка, пишется в консоль).
- При создании заказа списание остатка и создание заказа — в одной транзакции.
