# Shop — интернет-магазин (заказы)

Node.js + TypeScript + Express + PostgreSQL. Цены хранятся в копейках (integer, `price_cents`).

## Валюты

Товары имеют валюту: RUB, USD, EUR (по умолчанию RUB). В одном заказе нельзя смешивать товары в разных валютах — оформление (checkout) отклоняется с 400. Платёж и возврат проходят в валюте заказа.

## Запуск

```bash
npm install
npm run build
PORT=<порт> npm start   # по умолчанию порт из переменной окружения PORT
```

Схема таблиц создаётся автоматически при старте/тестах (`ensureSchema`).

## Тесты

```bash
npm test
```

## Правила оплаты

Заказ нельзя оплатить, если сумма меньше минимума: 100 RUB / 2 USD / 2 EUR.

## Статусы заказа

`pending` → `paid` → `delivered`; `cancelled` — из `pending` или `paid`.

- `pending` — заказ оформлен, не оплачен (остатки списаны).
- `paid` — оплачен (картой или PayPal).
- `delivered` — доставлен (ставит администратор; после доставки заказ не отменить).
- `cancelled` — отменён (pending: остатки возвращаются; paid: возврат денег + остатки + уведомление).

## API

Все эндпоинты кроме регистрации/логина/каталога требуют заголовок `Authorization: Bearer <token>`.

| Метод | Путь | Описание |
|-------|------|----------|
| POST | /api/auth/register | Регистрация покупателя `{email, password}` → `{token, user}` |
| POST | /api/auth/login | Вход `{email, password}` → `{token, user}` |
| GET  | /api/auth/me | Текущий пользователь |
| POST | /api/auth/logout | Выход (token сбрасывается) |
| GET  | /api/products | Каталог: `{id, name, price_cents, stock, currency}` |
| POST | /api/products | Создание товара (admin): `{name, price_cents, stock, currency?}` |
| GET  | /api/cart | Корзина покупателя (items + total_cents) |
| POST | /api/cart | Добавить в корзину `{product_id, qty}` |
| DELETE | /api/cart/:productId | Убрать товар из корзины |
| POST | /api/orders/checkout | Оформление заказа из корзины (списание остатков, статус pending; заказ в одной валюте) |
| GET  | /api/orders | Список заказов: buyer — свои; manager — все; admin — все; support — только платежи (с payment_method/transaction_code) |
| POST | /api/orders/:id/pay | Выбор способа оплаты (сумма >= минимума; иначе 400). Карта: `{method: "card", card_number}` (заглушка; 4000000000000002 всегда отклоняется). PayPal: `{method: "paypal"}` — создаётся заказ с approval_url |
| POST | /api/orders/:id/pay/capture | Захват PayPal-заказа `{paypal_order_id}` (после одобрения по approval_url) |
| POST | /api/orders/:id/deliver | Доставка (admin, только paid) → delivered |
| POST | /api/orders/:id/cancel | Отмена pending/paid заказа: остатки возвращаются на склад; если оплачен — возврат через того же провайдера и уведомление покупателю. Доставленный — нельзя |

## Роли

- `buyer` — покупатель (создаётся через `/api/auth/register`). Видит только свои заказы; отменяет свои pending/paid заказы.
- `manager` — менеджер (создаётся напрямую в БД). Видит все заказы; не может отменять.
- `admin` — администратор (создаётся напрямую в БД). Видит все заказы; может отменять любые заказы (кроме доставленных), включая оплаченные с возвратом.
- `support` — поддержка (создаётся напрямую в БД). Видит платежи (заказы с оплатой и их реквизитами); не может отменять/возвращать.

## Платёжные шлюзы и уведомления

- `src/gateway.ts` — заглушка карточного шлюза: карта `4000000000000002` отклоняется (402); возврат — `refundCard` (код транзакции, полученный при оплате).
- `src/paypal.ts` — заглушка PayPal API: сначала создаётся заказ с approval_url, затем захватывается (`capturePayPalOrder`), возврат — `refundPayPalOrder`.
- `src/notify.ts` — заглушка отправки уведомлений: запись в таблицу `notifications`.
