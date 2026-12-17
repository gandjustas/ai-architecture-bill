# shop-service

Веб-сервис управления заказами интернет-магазина.
Стек: Node.js, TypeScript, Express, PostgreSQL.

## Запуск

1. Создайте базу данных и примените схему:

   ```bash
   createdb shop
   psql "$DATABASE_URL" -f schema.sql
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

Все цены хранятся в копейках (целые числа).

## API

Все запросы/ответы — JSON. К защищённым эндпоинтам передавайте токен:
`Authorization: Bearer <token>`.

### Аутентификация
- `POST /api/auth/register` — `{ email, password }` — регистрация (роль `buyer`)
- `POST /api/auth/login` — `{ email, password }` — вход, возвращает `{ token }`

### Каталог
- `GET /api/products` — список товаров (доступен всем)
- `POST /api/products` — `{ title, price_cents, stock }` — только админ
- `PUT /api/products/:id` — только админ
- `DELETE /api/products/:id` — только админ

### Корина (покупатель)
- `GET /api/cart` — содержимое корзины
- `POST /api/cart` — `{ productId, qty }` — добавить товар
- `DELETE /api/cart/:productId` — убрать товар

### Заказы
- `POST /api/orders` — оформить заказ из корзины (списывает остатки, статус `pending`)
- `POST /api/orders/:id/pay` — оплата, статус `paid`. Покупатель выбирает способ в теле запроса:
  - `{ "method": "card" }` — оплата картой (заглушка карточного шлюза), метод по умолчанию
  - `{ "method": "paypal" }` — оплата через PayPal (заглушка PayPal API)
- `POST /api/orders/:id/cancel` — отмена неоплаченного заказа, остатки возвращаются на склад, статус `cancelled`
- `GET /api/orders` — покупатель видит свои заказы, администратор видит все

### Статусы заказа
- `pending` — ожидает оплаты
- `paid` — оплачен
- `cancelled` — отменён
