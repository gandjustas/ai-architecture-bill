# Shop — интернет-магазин (заказы)

Node.js + TypeScript + Express + PostgreSQL. Цены хранятся в копейках (integer, `price_cents`).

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

## API

Все эндпоинты кроме регистрации/логина/каталога требуют заголовок `Authorization: Bearer <token>`.

| Метод | Путь | Описание |
|-------|------|----------|
| POST | /api/auth/register | Регистрация покупателя `{email, password}` → `{token, user}` |
| POST | /api/auth/login | Вход `{email, password}` → `{token, user}` |
| GET  | /api/auth/me | Текущий пользователь |
| POST | /api/auth/logout | Выход (token сбрасывается) |
| GET  | /api/products | Каталог: `{id, name, price_cents, stock}` |
| POST | /api/products | Создание товара (admin): `{name, price_cents, stock}` |
| GET  | /api/cart | Корзина покупателя (items + total_cents) |
| POST | /api/cart | Добавить в корзину `{product_id, qty}` |
| DELETE | /api/cart/:productId | Убрать товар из корзины |
| POST | /api/orders/checkout | Оформление заказа из корзины (списание остатков, статус pending) |
| GET  | /api/orders | Список заказов: покупатель — свои, админ — все (с items) |
| POST | /api/orders/:id/pay | Оплата картой `{card_number}` (заглушка шлюза). Карта 4000000000000002 всегда отклоняется |
| POST | /api/orders/:id/cancel | Отмена pending-заказа с возвратом остатков на склад |

## Роли

- `buyer` — покупатель (создаётся через `/api/auth/register`).
- `admin` — администратор (создаётся напрямую в БД или служебным скриптом).

## Платёжный шлюз

`src/gateway.ts` — заглушка: карта `4000000000000002` отклоняется (402), остальные успешны.
