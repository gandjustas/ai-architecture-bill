# Сервис заказов интернет-магазина

REST API для управления заказами: пользователи с ролями, каталог товаров,
корзина, оформление заказа со списанием остатков, оплата картой или через
PayPal (шлюзы-заглушки), доставка, отмена заказа с возвратом остатков и
денег, уведомления покупателю.

**Стек:** Node.js, TypeScript, Express, PostgreSQL. Все суммы — целые числа в
минорных единицах валюты (`BIGINT` в БД): копейки для RUB, центы для USD/EUR
(у всех поддерживаемых валют 2 знака). Валюты: RUB, USD, EUR.

## Мультивалютность

- Товар хранит цену в минорных единицах и валюту (`currency`, ISO 4217).
- В одной корзине — только одна валюта: попытка добавить товар в другой валюте
  возвращает `409` с указанием валюты корзины.
- Заказ наследует валюту корзины; все позиции, платёж и возврат проходят
  в **валюте заказа** (суммы в `payments`/`refunds` хранятся с кодом валюты).
- Смена валюты товара администратором запрещена, пока товар лежит хоть в
  одной корзине (иначе корзины стали бы «смешанными»).
- В каталоге можно фильтровать по валюте: `GET /api/products?currency=USD`.

## Структура

```
db/schema.sql              — схема БД (идемпотентная, применяется при старте)
src/
  config.ts                — конфигурация из переменных окружения
  app.ts                   — сборка Express-приложения
  server.ts                — точка входа
  db/                      — пул подключений, инициализация схемы
  lib/                     — ошибки, валидация, валюты, хеширование паролей (scrypt)
  middleware/              — JWT-аутентификация, обработчик ошибок
  modules/
    auth/                  — регистрация, вход, профиль
    products/              — каталог (чтение всем, изменение — админу)
    cart/                  — корзина покупателя
    orders/                — заказы: оформление, оплата, доставка, отмена, списки
    payments/              — заглушки шлюзов (карта, PayPal), возвраты, просмотр платежей для сотрудников
    notifications/         — уведомления покупателю (отправка — заглушка)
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
Первых сотрудников создаёт seed-скрипт (публичная регистрация всегда даёт
роль `customer`):

```bash
npm run seed -- admin@example.com admin12345 "Администратор"
npm run seed -- manager@example.com manager12345 "Менеджер" manager
npm run seed -- support@example.com support12345 "Поддержка" support
```

## Модель данных и правила

- **Роли:** `customer` (покупатель), `manager`, `support`, `admin`.
  Покупатель видит только свои заказы; менеджер — все заказы и платежи;
  поддержка — платежи (без права возврата); администратор — всё, включая
  отмену любых заказов и отметку доставки.
- **Права по операциям:**

  | Операция | customer | manager | support | admin |
  |---|---|---|---|---|
  | Свои заказы | ✔ | ✔ | ✔ | ✔ |
  | Все заказы (чтение) | — | ✔ | ✔ | ✔ |
  | Платежи (чтение) | — | ✔ | ✔ | ✔ |
  | Корзина, покупка, оплата своих | ✔ | ✔ | ✔ | ✔ |
  | Отмена своих заказов (до сборки) | ✔ | ✔ | ✔ | ✔ |
  | Отмена чужих (→ refund, до сборки) | — | — | — | ✔ |
  | Начало сборки заказа | — | ✔ | — | ✔ |
  | Возвраты вне отмены | — | — | — | — |
  | Каталог (изменение) | — | — | — | ✔ |
  | Отметка доставки | — | — | — | ✔ |

  Покупатели видят платежи своих заказов в ответах оплаты; списком — только
  сотрудники. Возвраты выполняются только при отмене заказа — отдельного
  «админского refund» нет, поэтому поддержка не может возвращать деньги.
- **Статусы и этапы заказа:** `pending_payment` → `paid` → `delivered`; отмена
  возможна из `pending_payment` и `paid` → `cancelled`. Повторная оплата
  отклоняется. Доставку отмечает администратор
  (`POST /api/orders/:id/deliver`).
- **Сборка:** менеджер или администратор помечает заказ «сборка начата»
  (`POST /api/orders/:id/packing` → `packingStartedAt`). Разрешено для
  неоплаченных и оплаченных заказов. После начала сборки отменить заказ
  нельзя — ни покупателю, ни администратору.
- **Отмена и возвраты (причина обязательна):**
  - тот, кто отменяет, передаёт причину: `POST /api/orders/:id/cancel`
    с `{"reason": "..."}`; причина сохраняется в `orders.cancel_reason`,
    попадает в `refunds.reason` и в текст уведомления покупателю;
  - пока сборка не начата: неоплаченный (`pending_payment`) — отмена без
    денег; оплаченный (`paid`) — отмена с **возвратом денег** через того же
    провайдера, которым был оплачен заказ; остатки возвращаются на склад;
  - после начала сборки и для доставленных (`delivered`) — отмена запрещена
    (`409`); отменённый нельзя отменить повторно;
  - если шлюз отклонил возврат (`502`), транзакция откатывается целиком —
    заказ остаётся оплаченным.
- **Уведомления (отправка — заглушка):** «отправка» — вывод в консоль, история
  сохраняется в таблице `notifications`; покупатель может посмотреть свои
  уведомления через `GET /api/notifications`.
- **Остатки:** при оформлении заказа остатки списываются атомарно
  (`SELECT ... FOR UPDATE` в транзакции), при отмене — возвращаются на склад.
- **Платёж (заглушка), способ выбирает покупатель:**
  - **Карта** (`POST /api/orders/:id/pay`) — одношаговый шлюз: успех для любой
    валидной карты, кроме номера, оканчивающегося на `0000` (имитация
    «недостаточно средств»). Хранятся только последние 4 цифры.
  - **PayPal** (`POST /api/orders/:id/paypal`) — redirect-флоу из трёх шагов,
    как у реального PayPal API:
    1. `create` — сервис возвращает `paymentId` и `approvalUrl`;
    2. покупатель открывает `approvalUrl` («страница PayPal»,
       `GET /api/paypal/mock/:token`) и подтверждает (`?decision=approve`)
       или отклоняет (`?decision=cancel`) платёж;
    3. `capture` (`POST /api/orders/:id/paypal/capture`) — списание и перевод
       заказа в `paid`. Capture отклоняется для сумм свыше 50 000 000 минорных
       единиц (лимит тестового шлюза).
    Каждая попытка пишется в таблицу `payments` с `method = 'card' | 'paypal'`
    и статусами `pending → approved → succeeded | cancelled`. Новая сессия
    PayPal замещает предыдущую незавершённую; оплата другим способом или
    отмена заказа автоматически закрывает висячие сессии.
- **Скидки при оформлении** (`POST /api/orders`, опционально `{"promoCode": "..."}`):
  - сумма к оплате = сумма позиций − скидка; в DTO заказа: `subtotalMinor`
    (до скидки), `discountMinor`/`discountPercent` и `totalMinor` (после);
  - объёмная скидка **10%** — если сумма позиций больше 5000 ₽ в эквиваленте
    (100 USD / 100 EUR по фиксированным тестовым курсам);
  - промокод **SALE20** — **20%** (вводится покупателем при оформлении;
    неизвестный промокод — `400`, заказ не создаётся);
  - скидки **не складываются** — применяется большая (промокод сильнее
    объёмной);
  - предохранитель: скидка не может превышать **50%** суммы; округление
    вниз до минорной единицы;
  - платёж, возврат и правило минимальной суммы оплаты работают с суммой
    **после скидки** (`orders.total_minor`).
- **Минимальная сумма оплаты:** заказ нельзя оплатить, пока его сумма (после
  скидки) меньше 100 ₽ в эквиваленте — 100.00 RUB, 2.00 USD или 2.00 EUR
  (фиксированные тестовые курсы: 1 USD = 1 EUR = 50 ₽; в реальном сервисе
  курс грузился бы из внешнего источника). Проверка выполняется на всех
  входах в оплату — оплата картой, PayPal create и capture; нарушение
  возвращает `422`.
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
| GET | `/api/products?search=&currency=&limit=&offset=` | Каталог (публичный), фильтр по валюте |
| GET | `/api/products/:id` | Товар (публичный) |
| POST | `/api/products` | Создать товар (админ) |
| PATCH | `/api/products/:id` | Обновить товар/остаток (админ) |
| GET | `/api/cart` | Корзина |
| POST | `/api/cart/items` | Добавить `{productId, quantity}` |
| PATCH | `/api/cart/items/:productId` | Изменить количество `{quantity}` |
| DELETE | `/api/cart/items/:productId` | Убрать позицию |
| DELETE | `/api/cart` | Очистить корзину |
| POST | `/api/orders` | Оформить заказ из корзины (опционально `{"promoCode":"SALE20"}`) |
| GET | `/api/orders?status=&limit=&offset=` | Список заказов (админ: `?userId=`) |
| GET | `/api/orders/:id` | Заказ со позициями |
| POST | `/api/orders/:id/pay` | Оплатить картой `{number, holder, expiry, cvc}` |
| POST | `/api/orders/:id/paypal` | PayPal, шаг 1: создать платёж → `{payment, approvalUrl}` |
| GET | `/api/paypal/mock/:token` | «Страница PayPal»: HTML без `decision`, JSON при `?decision=approve\|cancel` |
| POST | `/api/orders/:id/paypal/capture` | PayPal, шаг 3: завершить подтверждённый платёж |
| POST | `/api/orders/:id/cancel` | Отменить заказ `{reason}` — только пока не начата сборка |
| POST | `/api/orders/:id/packing` | Начать сборку (manager, admin); блокирует отмену |
| POST | `/api/orders/:id/deliver` | Отметить доставку (админ): `paid` → `delivered` |
| GET | `/api/payments?orderId=&method=&status=&limit=&offset=` | Платежи (manager, support, admin) |
| GET | `/api/notifications?limit=&offset=` | Свои уведомления |

## Пример сценария (curl)

```bash
# 1. Регистрация покупателя
curl -s -X POST localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"password123","name":"Иван"}'
# => {"user":{...},"token":"..."}

TOKEN=...  # токен из ответа
# ADMIN_TOKEN / MANAGER_TOKEN / SUPPORT_TOKEN — токены сотрудников (см. npm run seed)

# 2. Товары (создаёт админ): цена в минорных единицах выбранной валюты
curl -s -X POST localhost:3000/api/products \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Кофемолка","description":"100 Вт","currency":"RUB","priceMinor":299900,"stock":10}'

# Товар в другой валюте
curl -s -X POST localhost:3000/api/products \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Keyboard","currency":"USD","priceMinor":4900,"stock":5}'

# 3. Корзина (позиция добавится, т.к. корзина пуста)
curl -s -X POST localhost:3000/api/cart/items \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"productId":1,"quantity":2}'

# Попытка добавить товар в другой валюте вернёт 409:
# "в одной корзине нельзя смешивать валюты" (сначала очистите корзину)
curl -s -X POST localhost:3000/api/cart/items \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"productId":2,"quantity":1}'

# 4. Оформление заказа (остатки списываются, корзина очищается).
#    Промокод — опционально: скидки не складываются, применяется большая
curl -s -X POST localhost:3000/api/orders \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"promoCode":"SALE20"}'
# => {"subtotalMinor":599800,"discountMinor":119960,"discountPercent":20,
#     "promoCode":"SALE20","totalMinor":479840,"currency":"RUB","status":"pending_payment",...}

# 5a. Оплата картой (карта на ...0000 будет отклонена шлюзом-заглушкой)
curl -s -X POST localhost:3000/api/orders/1/pay \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"number":"4111111111111111","holder":"IVAN IVANOV","expiry":"12/29","cvc":"123"}'

# 5b. Оплата через PayPal (redirect-флоу из трёх шагов)
# Шаг 1: создать платёж
curl -s -X POST localhost:3000/api/orders/1/paypal \
  -H "Authorization: Bearer $TOKEN"
# => {"payment":{...,"status":"pending"},"approvalUrl":"/api/paypal/mock/<token>"}

# Шаг 2: покупатель открывает approvalUrl и подтверждает (в браузере или curl)
curl -s "localhost:3000/api/paypal/mock/<token>?decision=approve"

# Шаг 3: capture — списание и перевод заказа в paid
curl -s -X POST localhost:3000/api/orders/1/paypal/capture \
  -H "Authorization: Bearer $TOKEN"

# 6. Отмена неоплаченного заказа (причина обязательна; остатки вернутся
#     на склад, придёт уведомление) — только пока не начата сборка
curl -s -X POST localhost:3000/api/orders/2/cancel \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"reason":"Передумал, закажу позже"}'

# 7. Сборка оплаченного заказа (manager или admin) — после этого отмена
#    невозможна ни для кого
curl -s -X POST localhost:3000/api/orders/1/packing \
  -H "Authorization: Bearer $MANAGER_TOKEN"

# 8. Доставка (только админ) -> статус delivered
curl -s -X POST localhost:3000/api/orders/1/deliver -H "Authorization: Bearer $ADMIN_TOKEN"

# 9. Отмена ОПЛАЧЕННОГО заказа с причиной: refund через провайдера исходного
#    платежа в валюте заказа, остатки на склад, уведомление с причиной
curl -s -X POST localhost:3000/api/orders/3/cancel \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"reason":"Товар нужен к другой дате"}'
# => {"status":"cancelled","cancelReason":"Товар нужен к другой дате",
#     "refunds":[{"method":"card","amountMinor":599800,"reason":"..."}],...}
# (попытка отменить заказ после начала сборки или доставленный вернёт 409)

# 10. Уведомления покупателя
curl -s localhost:3000/api/notifications -H "Authorization: Bearer $TOKEN"

# 11. Свои заказы / все заказы (менеджер или админ)
curl -s "localhost:3000/api/orders" -H "Authorization: Bearer $TOKEN"
curl -s "localhost:3000/api/orders?status=pending_payment" -H "Authorization: Bearer $ADMIN_TOKEN"

# 12. Платежи глазами поддержки (manager / support / admin; без права возврата)
curl -s "localhost:3000/api/payments?status=succeeded" -H "Authorization: Bearer $SUPPORT_TOKEN"
```

## Обработка ошибок

Ошибки возвращаются в формате `{"error": "сообщение", "details": {...}}`:
`400` — некорректные данные, `401` — нет/просрочен токен, `403` — нет прав,
`404` — не найдено, `409` — конфликт (пустая корзина, нехватка остатка,
повторная оплата, отмена доставленного, доставка неоплаченного), `402` —
платёж отклонён шлюзом, `422` — нарушение бизнес-правила (сумма ниже
минимальной для оплаты), `502` — шлюз отклонил возврат средств (транзакция
отката, заказ остаётся оплаченным), `500` — внутренняя ошибка.
