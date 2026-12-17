# shop-service

Веб-сервис управления заказами интернет-магазина.
Стек: Node.js, TypeScript, Express, PostgreSQL.

## Запуск

1. Создайте базу данных и примените схему:

   ```bash
   createdb shop
   psql "$DATABASE_URL" -f schema.sql
   ```

   Если база уже создана со старой схемой:

   ```sql
   ALTER TABLE products ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
     CHECK (currency IN ('RUB', 'USD', 'EUR'));
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB'
     CHECK (currency IN ('RUB', 'USD', 'EUR'));
   ALTER TABLE orders ALTER COLUMN status TYPE TEXT;
   ALTER TABLE orders DROP CONSTRAINT orders_status_check;
   ALTER TABLE orders ADD CONSTRAINT orders_status_check
     CHECK (status IN ('pending', 'paid', 'delivered', 'cancelled'));
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method TEXT
     CHECK (payment_method IN ('card', 'paypal'));
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_transaction_id TEXT;
   ```

2. Настройте переменные окружения (файл `.env`):

   ```
   DATABASE_URL=postgres://user:password@localhost:5432/shop
   JWT_SECRET=длинный-секретный-ключ
   PORT=3000
   ```

3. Установите зависимости и запустите:

   ```bash
   npm install
   npm run dev      # разработка
   npm run build && npm start   # продакшн
   ```

4. Сделайте первого пользователя администратором (зарегистрируйтесь через API, затем):

   ```sql
   UPDATE users SET role = 'admin' WHERE email = 'admin@example.com';
   ```

Все цены хранятся в копейках (целые числа). Товары бывают в валютах RUB, USD, EUR
(колонка `currency`, по умолчанию RUB). В одном заказе не может быть товаров в разных
валютах; платёж и возврат проходят в валюте заказа.

## API

Все запросы/ответы — JSON. К защищённым эндпоинтам передавайте токен:
`Authorization: Bearer <token>`.

### Аутентификация
- `POST /api/auth/register` — `{ email, password }` — регистрация (роль `buyer`)
- `POST /api/auth/login` — `{ email, password }` — вход, возвращает `{ token }`

### Каталог
- `GET /api/products` — список товаров (доступен всем)
- `POST /api/products` — `{ title, price_cents, currency?, stock }` — только админ
  (`currency` — одна из `RUB`, `USD`, `EUR`, по умолчанию `RUB`)
- `PUT /api/products/:id` — только админ
- `DELETE /api/products/:id` — только админ

### Корина (покупатель)
- `GET /api/cart` — содержимое корзины
- `POST /api/cart` — `{ productId, qty }` — добавить товар
- `DELETE /api/cart/:productId` — убрать товар

### Заказы
- `POST /api/orders` — оформить заказ из корзины (списывает остатки, статус `pending`).
  Все товары корзины должны быть в одной валюте — валюта сохраняется в заказе.
- `POST /api/orders/:id/pay` — оплата, статус `paid`. Покупатель выбирает способ в теле запроса:
  - `{ "method": "card" }` — оплата картой (заглушка карточного шлюза), метод по умолчанию
  - `{ "method": "paypal" }` — оплата через PayPal (заглушка PayPal API)
- `POST /api/orders/:id/deliver` — пометить заказ доставленным (статус `delivered`), только администратор
- `POST /api/orders/:id/cancel` — отмена заказа (только пока не доставлен):
  - остатки возвращаются на склад;
  - если заказ оплачен — создаётся возврат через того же провайдера, которым платили;
  - покупателю отправляется уведомление (отправка — заглушка в консоль)
- `GET /api/orders` — покупатель видит свои заказы, администратор видит все

### Статусы заказа
- `pending` — ожидает оплаты
- `paid` — оплачен
- `delivered` — доставлен (после этого отменить нельзя)
- `cancelled` — отменён
