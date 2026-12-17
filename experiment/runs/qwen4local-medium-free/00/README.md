# Shop Orders Service

Веб-сервис управления заказами интернет-магазина.

**Стек:** Node.js, TypeScript, Express, PostgreSQL. Все цены хранятся в копейках (`*_cents`, integer).

## Возможности

- Регистрация и вход (JWT), роли: `buyer` и `admin`
- Каталог товаров (цена, остаток на складе); управление товарами — только администратор
- Корзина покупателя
- Оформление заказа из корзины в одной транзакции (проверка остатков + списание)
- Оплата картой через заглушку платёжного шлюза
- Отмена неоплаченного заказа с возвратом остатков на склад
- Покупатель видит свои заказы, администратор — все (`GET /api/admin/orders`)

## Запуск

1. Поднять PostgreSQL:

   ```bash
   docker compose up -d
   ```

2. Настроить окружение:

   ```bash
   cp .env.example .env
   ```

3. Установить зависимости и запустить:

   ```bash
   npm install
   npm run dev        # разработка (tsx watch)
   # или
   npm run build && npm start
   ```

Схема БД (`schema.sql`) применяется автоматически при старте, админ создаётся из
`ADMIN_EMAIL` / `ADMIN_PASSWORD` (по умолчанию `admin@example.com` / `admin123`).

## API

Все ответы в JSON. Авторизация — заголовок `Authorization: Bearer <token>`.

### Аутентификация

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/auth/register` | `{ email, password, name }` → регистрация (роль `buyer`) |
| POST | `/api/auth/login` | `{ email, password }` → `{ user, token }` |
| GET | `/api/auth/me` | текущий пользователь |

### Товары

| Метод | Путь | Доступ | Описание |
|---|---|---|---|
| GET | `/api/products` | публичный | каталог |
| GET | `/api/products/:id` | публичный | карточка товара |
| POST | `/api/products` | admin | `{ title, description?, priceCents, stock }` |
| PATCH | `/api/products/:id` | admin | частичное обновление |
| DELETE | `/api/products/:id` | admin | удаление (409, если есть ссылки) |

### Корзина (только авторизованный покупатель)

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/cart` | содержимое корзины + `totalCents` |
| POST | `/api/cart` | `{ productId, quantity }` — добавить (увеличивает количество) |
| PUT | `/api/cart/:productId` | `{ quantity }` — установить количество |
| DELETE | `/api/cart/:productId` | убрать товар |
| DELETE | `/api/cart` | очистить корзину |

### Заказы

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/orders` | оформить заказ из корзины (списание остатков) |
| GET | `/api/orders` | свои заказы |
| GET | `/api/orders/:id` | свой заказ (админ видит любой) |
| POST | `/api/orders/:id/pay` | оплата: `{ card: { number, expiry, cvv } }` |
| POST | `/api/orders/:id/cancel` | отмена неоплаченного заказа (возврат остатков) |
| GET | `/api/admin/orders` | все заказы (admin) |

Статусы заказа: `pending_payment` → `paid` | `cancelled`.

### Заглушка платёжного шлюза

- номер карты — 16 цифр (пробелы/дефисы игнорируются), срок — `MM/YY`, CVV — 3–4 цифры;
- карты, оканчивающиеся на `0002` (например `4111111111110002`), всегда отклоняются — удобно для тестов;
- остальные валидно выглядящие карты проходят.

## Пример сценария (curl)

```bash
# регистрация покупателя
TOKEN=*** -s -X POST localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"secret1","name":"Ivan"}' | jq -r .token)

# товар создаёт админ
ADMIN_TOKEN=*** -s -X POST localhost:3000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@example.com","password":"***"}' | jq -r .token)
curl -s -X POST localhost:3000/api/products \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"title":"Клавиатура","priceCents":499900,"stock":10}'

# корзина и заказ
curl -X POST localhost:3000/api/cart -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"productId":1,"quantity":2}'
ORDER_ID=$(curl -s -X POST localhost:3000/api/orders -H "Authorization: Bearer $TOKEN" | jq -r .order.id)

# оплата (карта, оканчивающаяся на 0002, будет отклонена)
curl -X POST localhost:3000/api/orders/$ORDER_ID/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"card":{"number":"4111111111111111","expiry":"12/27","cvv":"123"}}'

# отмена неоплаченного заказа (остатки вернутся на склад)
curl -X POST localhost:3000/api/orders/$ORDER_ID/cancel -H "Authorization: Bearer $TOKEN"
```