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
  lib/                     — ошибки, валидация, валюты, регионы, хеширование паролей (scrypt)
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
роль `customer`). У сотрудников обязателен регион:

```bash
npm run seed -- admin@example.com admin12345 admin moscow
npm run seed -- manager-msk@example.com manager12345 manager moscow "Менеджер Москва"
npm run seed -- support-spb@example.com support12345 support spb "Поддержка СПб"
```

## Модель данных и правила

- **Регионы:** `moscow`, `spb`, `regions` («остальная Россия»). У каждого
  пользователя есть регион (покупатель указывает при регистрации), у заказа —
  **регион доставки**, берётся из адреса доставки при оформлении
  (`deliveryAddress.region`). Регион включён в JWT-токен.
- **Роли:** `customer` (покупатель), `manager`, `support`, `admin`.
  Покупатель и поддержка видят только свои заказы; менеджер и администратор —
  заказы и платежи **своего региона**; отменять чужие заказы могут менеджер
  и админ — только в своём регионе; оплата и доставка чужих заказов — только
  админ своего региона.
- **Права по операциям (с учётом регионов):**

  | Операция | customer | manager | support | admin |
  |---|---|---|---|---|
  | Свои заказы | ✔ | ✔ | ✔ | ✔ |
  | Заказы своего региона (чтение) | — | ✔ | — | ✔ |
  | Платежи своего региона (чтение) | — | ✔ | ✔ | ✔ |
  | Корзина, покупка, оплата своих | ✔ | ✔ | ✔ | ✔ |
  | Отмена своих заказов (до сборки) | ✔ | ✔ | ✔ | ✔ |
  | Отмена чужих в своём регионе (до сборки) | — | ✔ | — | ✔ |
  | Частичный возврат позиций в своём регионе | — | ✔ | — | ✔ |
  | Оплата/доставка чужих в своём регионе | — | — | — | ✔ |
  | Начало сборки заказа | — | ✔ | — | ✔ |
  | Возвраты вне отмены | — | — | — | — |
  | Каталог (изменение) | — | — | — | ✔ |
  | Отметка доставки | — | — | — | ✔ |

  Платежи (`GET /api/payments`) для всех сотрудников автоматически
  фильтруются по региону заказа доставки. Покупатели видят платежи своих
  заказов в ответах оплаты; списком — только сотрудники. Возвраты выполняются
  только при отмене заказа — отдельного «админского refund» нет, поэтому
  поддержка не может возвращать деньги.
- **Статусы и этапы заказа:** `pending_payment` → `paid` → `delivered`; отмена
  возможна из `pending_payment` и `paid` → `cancelled`. Повторная оплата
  отклоняется. Доставку отмечает администратор
  (`POST /api/orders/:id/deliver`).
- **Сборка:** менеджер или администратор помечает заказ «сборка начата»
  (`POST /api/orders/:id/packing` → `packingStartedAt`). Разрешено для
  неоплаченных и оплаченных заказов. После начала сборки отменить заказ
  нельзя — ни покупателю, ни администратору.
- **Частичный возврат позиций (без отмены заказа):**
  - менеджер или администратор **региона заказа** оформляет
    `POST /api/orders/:id/refund` с телом
    `{"items":[{"orderItemId":…,"quantity":…}],"reason":"…"}`;
  - заказ должен быть в статусе `paid` или `delivered` (у неоплаченного и
    отменённого возвращать нечего); статус заказа не меняется;
  - сумма возврата считается по возвращаемым позициям пропорционально
    **с учётом скидки заказа**: `gross × total / subtotal` (округление вниз);
  - по одному заказу — сколько угодно возвратов; суммарно они не могут
    превышать оплаченную и ещё не возвращённую часть (`422` иначе), а
    количество по позиции — купленное (`409`, см. `refundedQuantity`);
  - возврат распределяется по успешным платежам (FIFO): на каждый платёж —
    своя строка в `refunds` через его провайдера; состав позиций операции
    хранится в `refund_items`;
  - возвращённые позиции возвращаются на склад (`order_items.refunded_quantity`
    растёт, `products.stock` увеличивается);
  - покупателю отправляется уведомление (заглушка) с суммой и причиной.
- **Отмена и возвраты (причина обязательна):**
  - тот, кто отменяет, передаёт причину: `POST /api/orders/:id/cancel`
    с `{"reason": "..."}`; причина сохраняется в `orders.cancel_reason`,
    попадает в `refunds.reason` и в текст уведомления покупателю;
  - отменяются **все успешные платежи** — каждый через своего провайдера,
    на сумму этого платежа (частично оплаченный заказ тоже возвращается
    деньгами); остатки возвращаются на склад;
  - пока сборка не начата: отмена доступна и для неоплаченных, и для
    оплаченных (в т.ч. частично) заказов;
  - после начала сборки и для доставленных (`delivered`) — отмена запрещена
    (`409`); отменённый нельзя отменить повторно;
  - если хоть один шлюз отклонил возврат (`502`), транзакция откатывается
    целиком — заказ и платежи остаются как были.
- **Уведомления (отправка — заглушка):** «отправка» — вывод в консоль, история
  сохраняется в таблице `notifications`; покупатель может посмотреть свои
  уведомления через `GET /api/notifications`.
- **Остатки:** при оформлении заказа остатки списываются атомарно
  (`SELECT ... FOR UPDATE` в транзакции), при отмене — возвращаются на склад.
- **Платежи (заглушки), способ и количество выбирает покупатель:** заказ можно
  оплачивать **частями** и **разными способами** (несколько платежей по одному
  заказу). Заказ считается оплаченным, когда сумма успешных платежей
  достигает суммы заказа (`paidMinor >= totalMinor`); переплата запрещена
  (`422` с остатком в `details`).
  - **Карта** (`POST /api/orders/:id/pay`) — одношаговый шлюз. Тело:
    `{number, holder, expiry, cvc, amountMinor?}`; без `amountMinor` платёж
    закрывает весь остаток. Успех для любой валидной карты, кроме номера,
    оканчивающегося на `0000`; хранятся только последние 4 цифры.
  - **PayPal** (`POST /api/orders/:id/paypal`) — redirect-флоу из трёх шагов,
    как у реального PayPal API; опционально `{amountMinor}` — частичная
    оплата (несколько сессий последовательно):
    1. `create` — сервис возвращает `paymentId` и `approvalUrl` на сумму сессии;
    2. покупатель открывает `approvalUrl` («страница PayPal»,
       `GET /api/paypal/mock/:token`) и подтверждает (`?decision=approve`)
       или отклоняет (`?decision=cancel`) платёж;
    3. `capture` (`POST /api/orders/:id/paypal/capture`) — списание суммы
       сессии. Capture отклоняется для сумм свыше 50 000 000 минорных единиц.
    Активна одна сессия одновременно; после платежа другим способом сессии
    с суммой больше нового остатка автоматически отменяются, capture устаревшей
    сессии возвращает `409`.
  - **Минимальная сумма** (100 ₽ эквивалента, см. ниже) действует на заказ и
    на каждый частичный платёж; исключение — последний платёж на точный
    остаток (иначе заказ с малым «хвостом» нельзя было бы закрыть).
  - Каждая попытка пишется в таблицу `payments` с `method = 'card' | 'paypal'`
    и статусами `pending → approved → succeeded | cancelled`.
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
  входах в оплату — оплата картой, PayPal create и capture — и на каждый
  частичный платёж; исключение — последний платёж на точный остаток.
  Нарушение возвращает `422`.
- **Корзина:** уникальна на пользователя, позиции с указанием количества;
  при добавлении проверяется остаток с учётом уже лежащего в корзине.

## API

Авторизация: `Authorization: Bearer <token>` (кроме `/health`, каталога и
`auth/register` / `auth/login`).

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/auth/register` | Регистрация покупателя `{email, password, name, region}` → `{user, token}` |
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
| POST | `/api/orders` | Оформить заказ: `{deliveryAddress, promoCode?}` |
| GET | `/api/orders?status=&limit=&offset=` | Список заказов: свои / своего региона (manager, admin), фильтр `?userId=` |
| GET | `/api/orders/:id` | Заказ со позициями |
| POST | `/api/orders/:id/pay` | Оплатить картой (частично): `{number, holder, expiry, cvc, amountMinor?}` |
| POST | `/api/orders/:id/paypal` | PayPal, шаг 1: создать платёж (опц. `{amountMinor}`) → `{payment, approvalUrl}` |
| GET | `/api/paypal/mock/:token` | «Страница PayPal»: HTML без `decision`, JSON при `?decision=approve\|cancel` |
| POST | `/api/orders/:id/paypal/capture` | PayPal, шаг 3: завершить подтверждённый платёж |
| POST | `/api/orders/:id/refund` | Частичный возврат позиций (manager/admin региона): `{items, reason}` |
| POST | `/api/orders/:id/cancel` | Отменить заказ `{reason}` — только пока не начата сборка |
| POST | `/api/orders/:id/packing` | Начать сборку (manager, admin); блокирует отмену |
| POST | `/api/orders/:id/deliver` | Отметить доставку (админ): `paid` → `delivered` |
| GET | `/api/payments?orderId=&method=&status=&limit=&offset=` | Платежи своего региона (manager, support, admin) |
| GET | `/api/notifications?limit=&offset=` | Свои уведомления |

## Пример сценария (curl)

```bash
# 1. Регистрация покупателя (регион обязателен: moscow | spb | regions)
curl -s -X POST localhost:3000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"buyer@example.com","password":"password123","name":"Иван","region":"moscow"}'
# => {"user":{...,"region":"moscow"},"token":"..."}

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

# 4. Оформление заказа: адрес доставки обязателен (регион заказа = регион
#    из адреса), промокод — опционально; скидки не складываются
curl -s -X POST localhost:3000/api/orders \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "promoCode":"SALE20",
    "deliveryAddress": {
      "region": "moscow",
      "city": "Москва",
      "street": "ул. Тверская, 1",
      "postalCode": "101000"
    }
  }'
# => {"subtotalMinor":599800,"discountMinor":119960,"discountPercent":20,
#     "promoCode":"SALE20","totalMinor":479840,"currency":"RUB",
#     "deliveryRegion":"moscow","deliveryAddress":{...},"status":"pending_payment",...}

# 5a. Оплата частями (в т.ч. разными способами). Переплата запрещена (422),
#     заказ переходит в paid, когда сумма успешных платежей >= суммы заказа
curl -s -X POST localhost:3000/api/orders/1/pay \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"number":"4111111111111111","holder":"IVAN IVANOV","expiry":"12/29","cvc":"123","amountMinor":300000}'
# => {"order":{"paidMinor":300000,"totalMinor":479840,"status":"pending_payment",...},"payment":{...}}
curl -s -X POST localhost:3000/api/orders/1/pay \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"number":"4111111111111111","holder":"IVAN IVANOV","expiry":"12/29","cvc":"123"}'
# => без amountMinor платёж закрывает остаток; заказ становится paid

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

# 9a. Частичный возврат позиций БЕЗ отмены заказа (manager/admin региона):
#     сумма считается по позициям с учётом скидки, распределяется по платежам,
#     позиции возвращаются на склад
curl -s -X POST localhost:3000/api/orders/4/refund \
  -H "Authorization: Bearer $MANAGER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"items":[{"orderItemId":1,"quantity":1}],"reason":"Брак в одной из единиц"}'

# 10. Уведомления покупателя
curl -s localhost:3000/api/notifications -H "Authorization: Bearer $TOKEN"

# 11. Заказы и платежи сотрудников — только своего региона
curl -s "localhost:3000/api/orders" -H "Authorization: Bearer $TOKEN"
curl -s "localhost:3000/api/orders?status=pending_payment" -H "Authorization: Bearer $MANAGER_TOKEN"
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
