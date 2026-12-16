# Сервис заказов

Node.js + TypeScript + Express + PostgreSQL. Весь код в `src/index.ts`, схема в `schema.sql`. Цены в минимальных единицах валюты (копейки, центы); валюта товара — RUB, USD или EUR. В корзине и заказе товары только одной валюты, оплата и возврат идут в валюте заказа.

## Запуск

```
npm install
psql "$DATABASE_URL" -f schema.sql
npm run build
DATABASE_URL=postgres://... npm start
```

Роли и регионы назначает администратор через `PATCH /users/:id`. Менеджер, поддержка и администратор работают только с заказами, у которых `delivery_region` совпадает с их регионом (сравнение строк точное); сотрудник без региона чужих заказов не видит. Первый администратор назначается вручную после регистрации:

```sql
UPDATE users SET role = 'admin', region = 'Москва' WHERE email = 'admin@example.com';
```

## API

Авторизация: заголовок `Authorization: Bearer <token>` (токен из `/login`).

| Метод | Путь | Кто | Тело |
|---|---|---|---|
| POST | /register | все | `{email, password}` |
| POST | /login | все | `{email, password}` → `{token}` |
| POST | /logout | вошедший | |
| GET | /me | вошедший | |
| PATCH | /users/:id | админ | `{role?, region?}`; роли: customer, manager, support, admin |
| GET | /payments | поддержка / админ | платежи и возвраты по заказам своего региона (только просмотр) |
| GET | /products | все | |
| POST | /products | админ | `{name, price_kopecks, currency, stock}` |
| PATCH | /products/:id | админ | любые из `{name, price_kopecks, currency, stock}` |
| GET | /cart | вошедший | |
| PUT | /cart/:productId | вошедший | `{quantity}` (0 — убрать) |
| DELETE | /cart/:productId | вошедший | |
| POST | /orders | вошедший | `{delivery_address: {region, city, street, ...}, promo_code?}`; оформить заказ из корзины, остатки списываются |
| GET | /orders | вошедший | свои заказы; менеджер и админ — ещё и заказы своего региона |
| GET | /orders/:id | владелец / менеджер или админ региона | заказ с позициями и платежами |
| POST | /orders/:id/pay | владелец | `{method: "card", card_number, amount_kopecks?}` — списание сразу; `{method: "paypal", amount_kopecks?}` → `{payment, approve_url}`. Без `amount_kopecks` — весь остаток |
| POST | /orders/:id/payments/:paymentId/capture | владелец | завершить платёж PayPal после одобрения покупателем |
| POST | /orders/:id/cancel | владелец / менеджер или админ региона | `{reason}`; `pending` или `paid`, пока не началась сборка; оплаченный — возврат тем же провайдером с причиной; остатки возвращаются; покупателю уходит уведомление с причиной |
| POST | /orders/:id/start-assembly | менеджер / админ региона | отметить начало сборки (`pending` или `paid`) |
| POST | /orders/:id/deliver | админ региона | `paid` → `delivered`; доставленный заказ отменить нельзя |

Скидка при оформлении: 10%, если сумма больше 5000 RUB / 100 USD / 100 EUR; 20% по промокоду `SALE20`. Скидки не складываются (берётся большая) и не превышают 50%. В заказе хранятся `subtotal_kopecks`, `discount_kopecks` и `total_kopecks` — сумма после скидки, с ней работают оплата, возврат и проверка минимальной суммы.

Заказ на сумму меньше 100 RUB / 2 USD / 2 EUR оплатить нельзя (422).

Заказ можно оплачивать частями, несколькими платежами и разными способами (таблица `payments`). Заказ становится `paid`, когда сумма успешных платежей равна сумме заказа; платёж больше остатка отклоняется (422). При отмене возвращаются все успешные платежи, каждый через своего провайдера; незавершённые платежи PayPal помечаются `cancelled`.

Платёжный шлюз — заглушка: карта, оканчивающаяся на `0000`, отклоняется (402), остальные проходят. PayPal — тоже заглушка: создание заказа PayPal (сумма строкой в рублях) и его capture, который всегда успешен.
