# Shop Orders Service

Веб-сервис управления заказами интернет-магазина.

**Стек:** Node.js, TypeScript, Express, PostgreSQL. Все цены хранятся в копейках (`*_cents`, integer).

## Возможности

- Регистрация и вход (JWT), роли: `buyer`, `manager`, `support`, `admin`
- Каталог товаров (цена в копейках, валюта RUB/USD/EUR, остаток на складе); управление товарами — только администратор
- Многовалютность: у товара есть валюта (RUB/USD/EUR); в одном заказе нельзя смешивать товары в разных валютах; платёж и возврат проходят в валюте заказа
- Корзина покупателя
- Оформление заказа из корзины в одной транзакции (проверка остатков + списание); скидки: 10% при сумме > 5000 RUB, 20% по промокоду SALE20 (не складываются, не более 50%); оплата, возврат и минимальная сумма считаются от суммы после скидки
- Оплата картой через заглушку платёжного шлюза или через PayPal (второй заглушечный шлюз с другим API); способ оплаты выбирает покупатель
- Бизнес-правило: заказ нельзя оплатить, если сумма меньше минимальной — 100 RUB / 2 USD / 2 EUR (ответ 422)
- Отмена неоплаченного заказа с возвратом остатков на склад
- Этап сборки: менеджер/админ может отметить «сборка начата»; после этого заказ нельзя отменить (ни оплаченный, ни неоплаченный)
- Отмена оплаченного заказа (пока сборка не началась): возврат денег через того же провайдера (карта/PayPal), возврат остатков и уведомление покупателю (заглушка)
- Причина отмены обязательна: её передаёт тот, кто отменяет; она уходит в возврат и в уведомление и сохраняется в заказе (`cancel_reason`)
- Статус «доставлен»: после доставки заказ отменить нельзя; выставляет администратор
- Покупатель видит свои заказы, менеджер и администратор — все (`GET /api/admin/orders`), поддержка — только платежи (без возвратов)

## Роли

| Роль | Заказы | Платежи/возвраты | Прочее |
|---|---|---|---|
| `buyer` | свои заказы; отмена своих заказов | оплата своих заказов | корзина |
| `manager` | все заказы (чтение); старт сборки | — | — |
| `support` | — (только платежи) | просмотр платежей; возвраты запрещены | — |
| `admin` | все заказы; отмена любых заказов | — | каталог, отметка «доставлен», назначение ролей |

Роль пользователю выдаёт администратор: `PATCH /api/admin/users/:id/role`.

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
| POST | `/api/products` | admin | `{ title, description?, priceCents, currency?, stock }` (`currency` — RUB/USD/EUR, по умолчанию RUB) |
| PATCH | `/api/products/:id` | admin | частичное обновление |
| DELETE | `/api/products/:id` | admin | удаление (409, если есть ссылки) |

### Корзина (только авторизованный покупатель)

| Метод | Путь | Описание |
|---|---|---|
| GET | `/api/cart` | содержимое корзины + `totalsByCurrency` (корзина может содержать разные валюты) |
| POST | `/api/cart` | `{ productId, quantity }` — добавить (увеличивает количество) |
| PUT | `/api/cart/:productId` | `{ quantity }` — установить количество |
| DELETE | `/api/cart/:productId` | убрать товар |
| DELETE | `/api/cart` | очистить корзину |

### Заказы

| Метод | Путь | Описание |
|---|---|---|
| POST | `/api/orders` | оформить заказ из корзины (списание остатков). Все товары корзины должны быть в одной валюте, иначе 400. Тело: `{ promoCode?: "SALE20" }` |
| GET | `/api/orders` | свои заказы (buyer); все заказы (manager, admin); для support — 403 |
| GET | `/api/orders/:id` | свой заказ (buyer); любой (manager, admin); для support — 403 |
| POST | `/api/orders/:id/pay` | оплата; способ выбирает покупатель: `{ card: { number, expiry, cvv } }` **или** `{ paypal: { email } }`. Если сумма заказа ниже минимальной (100 RUB / 2 USD / 2 EUR) — 422 |
| POST | `/api/orders/:id/cancel` | отмена заказа с обязательной причиной `{ reason }`; см. правила ниже |
| GET | `/api/admin/orders` | все заказы (admin, manager) |
| POST | `/api/admin/orders/:id/deliver` | отметить оплаченный заказ доставленным (admin) |
| POST | `/api/admin/orders/:id/start-assembly` | отметить «сборка начата» (admin, manager); после этого заказ нельзя отменить |
| PATCH | `/api/admin/users/:id/role` | `{ role: buyer\|manager\|support\|admin }` (admin, нельзя себе) |
| GET | `/api/support/payments` | платежи по всем заказам: метод, paymentId, paidAt, refundId, refundedAt (support, admin) |

Статусы заказа: `pending_payment` → `paid` → `delivered`; отмена возможна из `pending_payment` и `paid` → `cancelled`.
После успешной оплаты в заказе фиксируется `paymentMethod` (`card` | `paypal`) и `currency` — валюта заказа.

### Многовалютность

- У товара есть поле `currency`: `RUB`, `USD` или `EUR` (по умолчанию `RUB`).
- В корзине могут быть товары в разных валютах; при оформлении заказа проверяется единая валюта — смешанный заказ отклоняется (400).
- Валюта заказа фиксируется в поле `currency` заказа; позиции заказа хранят цены в этой валюте.
- Платёж и возврат (refund) всегда проходят в валюте заказа — шлюзы получают её в запросе и валидируют.
- Минимальная сумма оплаты задаётся в копейках для каждой валюты (`MIN_AMOUNT_CENTS` в `src/currency.ts`): 10000 RUB, 200 USD, 200 EUR. Заказ с меньшей суммой к оплате не допускается (422) — статус заказа при этом не меняется.

### Скидки

Правила (модуль `src/discounts.ts`, суммы в копейках):
- **Скидка за сумму**: 10%, если сумма заказа больше 5000 RUB (правило определено для заказов в RUB);
- **Промокод**: 20% при промокоде `SALE20` (покупатель вводит его при оформлении; неизвестный промокод — 400);
- скидки **не складываются** — применяется большая;
- скидка не может превышать **50%** суммы заказа.

В заказе хранятся `baseTotalCents` (сумма без скидки), `discountCents` (скидка), `promoCode` и итоговая `totalCents`. **Оплата, возврат и правило минимальной суммы работают с `totalCents`, т.е. с суммой после скидки.**

### Отмена заказа

Тело запроса: `{ "reason": "..." }` — причина отмены обязательна (иначе 400).

Правила:
- доставленный (`delivered`) и уже отменённый заказ отменить нельзя (409);
- если сборка уже начата (`assembly_started`), отменить нельзя ни оплаченный, ни неоплаченный заказ (409);
- из `pending_payment` (сборка не начата): остатки возвращаются на склад, без возврата денег;
- из `paid` (сборка не начата): остатки возвращаются на склад, а деньги возвращаются через того же провайдера, которым платили (`refundCardPayment` / `refundPayPalPayment` — заглушки, получают причину отмены); в ответе приходит `refund: { method, currency, reason, refundId, ... }`;
- причина сохраняется в заказе (`cancelReason` в сериализации) и включается в текст уведомления покупателю;
- покупателю отправляется уведомление об отмене с причиной (`services/notifications.ts` — заглушка, пишет в лог).

Отмена заказа: покупатель — только свои; администратор — любые. Менеджер и поддержка отменять заказы не могут (403). Поддержка видит платежи через `GET /api/support/payments` и не может делать возвраты.

### Заглушки платёжных шлюзов

Способ оплаты выбирается по тому, какое поле передано в `/pay`: `card` или `paypal`. Передать оба или ни одного — ошибка 400.

**Карточный шлюз** (`services/paymentGateway.ts`):
- номер карты — 16 цифр (пробелы/дефисы игнорируются), срок — `MM/YY`, CVV — 3–4 цифры;
- карты, оканчивающиеся на `0002` (например `4111111111110002`), всегда отклоняются — удобно для тестов;
- остальные валидно выглядящие карты проходят.

**PayPal-шлюз** (`services/paypalGateway.ts`, отдельный API):
- запрос: `{ paypal: { email } }` — e-mail плательщика;
- ответ при успехе: `{ method: "paypal", paymentId: "PAY-...", status: "COMPLETED" }`;
- e-mail плательщика, начинающийся с `decline` (например `decline@paypal.test`), всегда отклоняется — удобно для тестов;
- остальные валидные e-mail проходят.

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
  -d '{"title":"Клавиатура","priceCents":499900,"currency":"RUB","stock":10}'

# корзина и заказ (промокод SALE20 — по желанию)
curl -X POST localhost:3000/api/cart -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"productId":1,"quantity":2}'
ORDER_ID=$(curl -s -X POST localhost:3000/api/orders -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"promoCode":"SALE20"}' | jq -r .order.id)

# оплата картой (карта, оканчивающаяся на 0002, будет отклонена)
curl -X POST localhost:3000/api/orders/$ORDER_ID/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"card":{"number":"4111111111111111","expiry":"12/27","cvv":"123"}}'

# ...или оплата через PayPal
curl -X POST localhost:3000/api/orders/$ORDER_ID/pay -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"paypal":{"email":"buyer@paypal.test"}}'

# старт сборки (менеджер/админ) — после этого отмена невозможна
curl -X POST localhost:3000/api/admin/orders/$ORDER_ID/start-assembly -H "Authorization: Bearer $ADMIN_TOKEN"

# отмена заказа с обязательной причиной (остатки вернутся на склад)
curl -X POST localhost:3000/api/orders/$ORDER_ID/cancel -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"reason":"Передумал"}'

# админ отмечает доставленный заказ
curl -X POST localhost:3000/api/admin/orders/$ORDER_ID/deliver -H "Authorization: Bearer $ADMIN_TOKEN"
```