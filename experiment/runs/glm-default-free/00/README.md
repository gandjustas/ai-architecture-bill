# Сервис заказов интернет-магазина

REST API для управления заказами: пользователи с ролями, каталог товаров,
корзина, оформление заказа со списанием остатков, оплата картой через
шлюз-заглушку, отмена неоплаченного заказа с возвратом остатков.

**Стек:** Node.js, TypeScript, Express, PostgreSQL. Все цены — целые числа в
копейках (`BIGINT` в БД), чтобы избежать ошибок округления.

## Структура

```
db/schema.sql              — схема БД (идемпотентная, применяется при старте)
src/
  config.ts                — конфигурация из переменных окружения
  app.ts                   — сборка Express-приложения
  server.ts                — точка входа
  db/                      — пул подключений, инициализация схемы
  lib/                     — ошибки, валидация, хеширование паролей (scrypt)
  middleware/              — JWT-аутентификация, обработчик ошибок
  modules/
    auth/                  — регистрация, вход, профиль
    products/              — каталог (чтение всем, изменение — админу)
    cart/                  — корзина покупателя
    orders/                — заказы: оформление, оплата, отмена, списки
    payments/              — заглушка платёжного шлюза
  scripts/createAdmin.ts   — создание первого администратора
```

## Запуск

```bash
npm install
cp .env.example .env      # при необходимости поправьте PG* и JWT_SECRET
npm run dev               # разработка (tsx watch)
# или
npm run build && npm start
```

Схема БД применяется автоматически при старте (`INIT_DB=true` в `.env`).
Первого администратора создаёт seed-скрипт (публичная регистрация всегда
даёт роль `customer`):

```bash
npm run seed -- admin@example.com admin12345 "Администратор"
```

## Модель данных и правила

- **Роли:** `customer` (покупатель) и `admin`. Покупатель видит только свои
  заказы, администратор — все (плюс фильтры `?status=` и `?userId=`).
- **Статусы заказа:** `pending_payment` → `paid` или `cancelled`. Оплаченный
  заказ нельзя отменить, повторная оплата отклоняется.
- **Остатки:** при оформлении заказа остатки списываются атомарно
  (`SELECT ... FOR UPDATE` в транзакции), при отмене — возвращаются на склад.
- **Платёж (заглушка):** успех для любой валидной карты, кроме номера,
  оканчивающегося на `0000` (имитация «недостаточно средств»). Каждая попытка
  пишется в таблицу `payments`; хранятся только последние 4 цифры карты.
- **Корзина:** уникальна на пользователя, позиции с указанием количества;
  при добавлении проверяется остаток с учётом уже лежащего в корзине.

## API

Авторизация: `Authorization: Bearer <token>` (кроме `/health`, каталога и
`auth/register` / `auth/login`).

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/auth/register` | Регистрация покупателя → `{user, token}` |
| POST | `/api/auth/login` | Вход → `{user, token}` |
| GET | `/api/auth/me` | Текущий профиль |
| GET | `/api/products?search=&limit=&offset=` | Каталог (публичный) |
| GET | `/api/products/:id` | Товар (публичный) |
| POST | `/api/products` | Создать товар (админ) |
| PATCH | `/api/products/:id` | Обновить товар/остаток (админ) |
| GET | `/api/cart` | Корзина |
| POST | `/api/cart/items` | Добавить `{productId, quantity}` |
| PATCH | `/api/cart/items/:productId` | Изменить количество `{quantity}` |
| DELETE | `/api/cart/items/:productId` | Убрать позицию |
| DELETE | `/api/cart` | Очистить корзину |
| POST | `/api/orders` | Оформить заказ из корзины |
| GET | `/api/orders?status=&limit=&offset=` | Список заказов (админ: `?userId=`) |
| GET | `/api/orders/:id` | Заказ со позициями |
| POST | `/api/orders/:id/pay` | Оплатить `{number, holder, expiry, cvc}` |
| POST | `/api/orders/:id/cancel` | Отменить неоплаченный заказ |

## Пример сценария (curl)

```bash
# 1. Регистрация покупателя
curl -s -X POST localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"password123","name":"Иван"}'
# => {"user":{...},"token":"..."}

TOKEN=...  # токен из ответа

# 2. Товары (создаёт админ)
curl -s -X POST localhost:3000/api/products \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Кофемолка","description":"100 Вт","priceKopecks":299900,"stock":10}'

# 3. Корзина
curl -s -X POST localhost:3000/api/cart/items \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"productId":1,"quantity":2}'

# 4. Оформление заказа (остатки списываются, корзина очищается)
curl -s -X POST localhost:3000/api/orders -H "Authorization: Bearer $TOKEN"

# 5. Оплата (карта на ...0000 будет отклонена шлюзом-заглушкой)
curl -s -X POST localhost:3000/api/orders/1/pay \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"number":"4111111111111111","holder":"IVAN IVANOV","expiry":"12/29","cvc":"123"}'

# 6. Отмена неоплаченного заказа (остатки вернутся на склад)
curl -s -X POST localhost:3000/api/orders/1/cancel -H "Authorization: Bearer $TOKEN"

# 7. Свои заказы / все заказы (админ)
curl -s "localhost:3000/api/orders" -H "Authorization: Bearer $TOKEN"
curl -s "localhost:3000/api/orders?status=pending_payment" -H "Authorization: Bearer $ADMIN_TOKEN"
```

## Обработка ошибок

Ошибки возвращаются в формате `{"error": "сообщение", "details": {...}}`:
`400` — некорректные данные, `401` — нет/просрочен токен, `403` — нет прав,
`404` — не найдено, `409` — конфликт (пустая корзина, нехватка остатка,
повторная оплата, отмена оплаченного), `402` — платёж отклонён шлюзом,
`500` — внутренняя ошибка.
