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
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS picking_started BOOLEAN NOT NULL DEFAULT false;
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE order_items ADD COLUMN IF NOT EXISTS refunded BOOLEAN NOT NULL DEFAULT false;
   ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_cents INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE IF NOT EXISTS refunds (
       id           SERIAL PRIMARY KEY,
       order_id     INTEGER NOT NULL REFERENCES orders(id),
       amount_cents INTEGER NOT NULL,
       created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
   );
   ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT NOT NULL DEFAULT 'unspecified';
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipping_address TEXT NOT NULL DEFAULT '';
   ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_region TEXT NOT NULL DEFAULT '';
   ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
   ALTER TABLE users ADD CONSTRAINT users_role_check
     CHECK (role IN ('buyer', 'manager', 'support', 'admin'));
   ```

   Таблицу `payments` для уже созданной базы:

   ```sql
   CREATE TABLE IF NOT EXISTS payments (
       id             SERIAL PRIMARY KEY,
       order_id       INTEGER NOT NULL REFERENCES orders(id),
       method         TEXT NOT NULL CHECK (method IN ('card', 'paypal')),
       transaction_id TEXT NOT NULL,
       amount_cents   INTEGER NOT NULL,
       currency       TEXT NOT NULL,
       created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
   );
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

4. Назначьте роли пользователей через SQL (роль по умолчанию — `buyer`):

   ```sql
   UPDATE users SET role = 'admin'   WHERE email = 'admin@example.com';
   UPDATE users SET role = 'manager' WHERE email = 'manager@example.com';
   UPDATE users SET role = 'support' WHERE email = 'support@example.com';
   ```

Все цены хранятся в копейках (целые числа). Товары бывают в валютах RUB, USD, EUR
(колонка `currency`, по умолчанию RUB). В одном заказе не может быть товаров в разных
валютах; платёж и возврат проходят в валюте заказа.

## Бизнес-правила
- В одном заказе не могут быть товары в разных валютах.
- Скидка при оформлении (не складывается, применяется большая, не больше 50% суммы):
  - если сумма заказа больше порога «крупного заказа» (5000 RUB и эквиваленты
    5000 USD / 5000 EUR в копейках) — скидка 10%;
  - если указан промокод `SALE20` (передаётся в `POST /api/orders` как `{ "promoCode": "SALE20" }`) — скидка 20%.
  - В заказе хранится сумма после скидки (`total_cents`) и размер скидки (`discount_cents`).
- Оплата, возврат и минимальная сумма работают с суммой после скидки.
- Заказ нельзя оплатить, если сумма после скидки меньше минимальной для валюты заказа:
  100 RUB, 2 USD или 2 EUR (иначе — 400 при оплате).
- После начала сборки заказа отменить его нельзя (ни оплаченный, ни неоплаченный).
- Отмена возможна только до начала сборки и доставки; причину отмены передаёт
  тот, кто отменяет — она уходит в возврат и в уведомление покупателю.
- Частичный возврат без отмены заказа:
  - делает менеджер или администратор того же региона, указывая позиции заказа (`itemIds`);
  - сумма возврата считается по позициям с учётом скидки заказа (скидка распределяется
    пропорционально стоимости позиций);
  - по одному заказу возможно несколько возвратов, в сумме не больше оплаченного;
  - возврат распределяется по платежам заказа (старые платежи первыми), каждый —
    через своего провайдера;
  - возвращённые позиции возвращаются на склад и больше не могут быть возвращены.

## Роли
У каждого пользователя есть регион (`region`). У заказа есть регион доставки
(`delivery_region`) — берётся из адреса доставки, указанного при оформлении.
- `buyer` — покупатель: видит только свои заказы, отменяет свои заказы;
- `manager` — менеджер: видит заказы своего региона и может отменять их;
- `support` — поддержка: видит платежи только по заказам своего региона, возвратов не делает;
- `admin` — администратор: то же, что менеджер (заказы и отмены своего региона),
  плюс управление товарами, отметка доставки и просмотр всех платежей.

## API

Все запросы/ответы — JSON. К защищённым эндпоинтам передавайте токен:
`Authorization: Bearer <token>`.

### Аутентификация
- `POST /api/auth/register` — `{ email, password, region? }` — регистрация (роль `buyer`,
  регион по умолчанию `unspecified`)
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
  Тело запроса:
  - `{ "shippingAddress": "РЕГИОН, адрес" }` — обязателен; регион доставки берётся из адреса;
  - `{ "promoCode": "SALE20" }` — опционально, промокод на скидку 20%.
- `POST /api/orders/:id/pay` — оплата, заказ можно оплачивать частями и разными способами.
  Тело запроса:
  - `{ "method": "card" | "paypal" }` — способ оплаты этого платежа (card по умолчанию);
  - `{ "amount_cents": N }` — сумма платежа в копейках (опционально; по умолчанию — весь остаток).
  Правила:
  - переплата запрещена (сумма платежа не больше остатка к оплате, иначе 400);
  - заказ считается оплаченным (статус `paid`), когда сумма успешных платежей
    не меньше суммы заказа после скидки;
  - в ответе возвращаются `paid_cents` и `remaining_cents`.
- `POST /api/orders/:id/start-picking` — отметить начало сборки заказа
  (только менеджер или администратор, только для оплаченного заказа)
- `POST /api/orders/:id/deliver` — пометить заказ доставленным (статус `delivered`), только администратор
- `POST /api/orders/:id/refund` — частичный возврат без отмены заказа.
  Тело: `{ "itemIds": [id позиции, ...] }`. Только менеджер или администратор того же региона.
  В ответе — созданная запись возврата и распределение по платежам (`distribution`).
- `POST /api/orders/:id/cancel` — отмена заказа, тело `{ "reason": "причина отмены" }` (обязательно):
  - свой заказ отменяет покупатель; чужой — менеджер или администратор того же региона;
  - отменить можно только пока сборка не начата и заказ не доставлен;
  - остатки возвращаются на склад;
  - если у заказа есть успешные платежи — все они возвращаются через тех же провайдеров, которыми платили;
  - покупателю отправляется уведомление с причиной отмены (отправка — заглушка в консоль)
- `GET /api/orders` — покупатель и поддержка видят только свои заказы,
  менеджер и администратор видят только заказы своего региона
- `GET /api/payments` — список платежей; поддержка и администратор.
  Поддержка видит платежи только по заказам своего региона.

### Статусы заказа
- `pending` — ожидает оплаты
- `paid` — оплачен
- `delivered` — доставлен (после этого отменить нельзя)
- `cancelled` — отменён
