# Order Service

A web service for managing an online store's orders — Node.js + TypeScript + Express + PostgreSQL.

## Features

- **Authentication & authorization** — email/password registration (always creates a *customer*), login, JWT bearer tokens, four roles: `customer`, `manager`, `support`, `admin`. Admins create other users (any role) via the admin API. Every user carries a **region** (set at registration / admin creation) which scopes the ops roles — see **Regions** below.
- **Product catalog** — price in **minor units** (kopecks for RUB, cents for USD/EUR) with currency `RUB`/`USD`/`EUR`, and warehouse stock, public read access.
- **Multi-currency** — products carry a currency; a single order cannot mix products from different currencies (`409` at checkout); payment and refund always happen in the order's currency.
- **Shopping cart** — per-user cart with quantity merge/set/remove/clear and stock validation.
- **Order checkout** — transactional: locks products → validates stock → decrements stock → creates order (status `pending`) with price snapshot → clears cart. Customers (and admins) only. The order total is the **discounted** amount — see **Discounts** below. A **delivery address** is required at checkout — the address is stored on the order and its **delivery region** scopes the order for ops teams (see **Regions**).
- **Payment** — the buyer chooses the method per payment: card charge (`src/services/paymentGateway.ts`) or PayPal (`src/services/paypalGateway.ts`), both deliberately deterministic stubs. **Orders can be paid in parts** — several successful payments, each via the gateway of the buyer's choosing (card and PayPal may be mixed). The order becomes `paid` once the sum of successful payments reaches the order total; a partially paid order stays `pending` (its `payments` list on the order shows the progress). Overpayment is forbidden (400). `amount_kopecks` is optional — omitted, the charge covers the remaining balance. Known test cases decline deterministically. An order cannot be paid when its amount is below the minimum — **100 RUB** (10 000 kopecks), **2 USD** (200 cents) or **2 EUR** (200 cents) — the attempt fails with 400.
- **Assembly & delivery** — an admin marks an order as assembled (`POST /orders/:id/assemble`) — a one-way flag that gates cancellation — and a `paid` order as `delivered`. Once assembly has started, an order cannot be cancelled (paid or unpaid). Delivered orders cannot be cancelled either.
- **Cancellation** — pending orders are cancelled with stock returned (no refund when no successful payments exist); any order with successful payments — partially paid or fully paid — is cancelled with a **refund of the remaining amount** (full amount, or the part left after partial refunds) through the gateway the money was paid with (card or PayPal), plus stock returned and a buyer notification (stub sender). A cancellation reason is **required** (`{ "reason": "..." }`) and is recorded on the order, included in the refund result and in the notification. It is only possible before assembly has started; delivered/cancelled/assembled orders cannot be cancelled. Cancel/refund is limited to `customer` (own orders), `manager` and `admin` (orders in their region).
- **Partial refunds** — a manager or admin can refund part of an order **without cancelling it** (`POST /orders/:id/refund`), by returning positions: `{ "items": [{ "product_id": 1, "quantity": 1 }], "reason": "..." }`. The refund amount is derived from the returned positions with the order's discount taken into account (`subtotal × total / subtotal-with-discount`). Several refunds per order are allowed — the cumulative total may not exceed the amount paid (both card and PayPal parts). Returned positions are returned to stock. If the order was paid via several payments, the refund is spread across them (oldest first). Recorded on the order as `refunds[]` (with per-position items and per-payment allocation). Manager/admin only (region-scoped); customer/support: 403.
- **Order visibility** — customers see their own orders; managers and admins see orders in their region; support sees the payment-only view of orders in their region (no line items); all others see nothing.

### Regions

Every user carries a **region** (free-text label, normalized to lowercase — e.g. `moscow`, `spb`), required at registration and at admin user creation. Every order carries a **delivery region**, taken from the delivery address the buyer passes at checkout (`POST /orders` body: `{ "delivery_address": { "line": "ул. Ленина, 1", "region": "moscow", "city": "Москва" } }` — `line` and `region` required, `city` optional). The stored address is the line (plus city when given); the normalized region is stored on the order.

Access is **region-scoped**:

- `customer` — only own orders (region-independent);
- `manager` / `admin` — only orders in their region (view and cancel; admin also assembles/delivers);
- `support` — payment-only view of orders in their region;
- ops users with no region (legacy accounts) see nothing — they must be given a region at creation.

Cross-region access attempts fail with 404 (existence is not revealed). Orders delivered before this feature shipped are backfilled with the region `unknown`.

### Discounts

Two rules, never stacked — the **larger** applies, capped at 50% of the subtotal:

- subtotal **above 5000 RUB** (5000.00 RUB = 500 000 kopecks; equivalently 100.00 USD / 100.00 EUR at the 50 RUB = 1 USD/EUR ratio) → **10%** off;
- promo code **`SALE20`** entered at checkout (`POST /orders` body: `{ "promo_code": "SALE20" }`) → **20%** off. Unknown promo codes are rejected with 400.

`total_kopecks` on the order is the amount **after** the discount; `discount_kopecks` stores how much was subtracted (`subtotal = total + discount`), `promo_code` the applied code. Payment, refund and the minimum-payment rule all operate on the discounted amount.

### Roles and permissions

| Capability | customer | manager | support | admin |
| ---------- | -------- | ------- | ------- | ----- |
| View orders | own only | own region (full) | own region (payment-only view) | own region (full) |
| Checkout | ✅ | ❌ | ❌ | ✅ |
| Pay (own region) | ✅ own | ❌ | ❌ | ✅ own region |
| Assemble | ❌ | ❌ | ❌ | ✅ own region |
| Deliver | ❌ | ❌ | ❌ | ✅ own region |
| Cancel (restock) | ✅ own | ✅ own region | ❌ | ✅ own region |
| Refund on cancel (paid orders) | ✅ own | ✅ own region | ❌ | ✅ own region |
| Partial refund (positions) | ❌ | ✅ own region | ❌ | ✅ own region |
| Admin API (products/users/orders) | ❌ | ❌ | ❌ | ✅ own region |

Orders can only be cancelled before assembly has started (`assembly_started_at` is set by the assembler). Once assembly has started, neither pending nor paid orders can be cancelled.

Support's view (`GET /orders`, `GET /orders/:id`, with `view: "payments"`) contains only payment-related data — status, amounts, currency, timestamps, method, transaction ids, the full `payments` list (amount, method, transaction id per payment), `paid_amount_kopecks`, `remaining_kopecks`, `refunded_amount_kopecks` (sum of partial refunds) and a derived `payment_status` (`unpaid` | `partial` | `paid` | `delivered` | `refunded` | `cancelled`) — without items, quantities or prices.

### Stock semantics

Stock is reserved at checkout time. The order is created in `pending` state; only the `paid`/`delivered`/`cancelled` transitions change anything afterwards. Cancelling an order returns the reserved units to the warehouse — together with the refund of the remaining payments for partially/fully paid orders. A **partial refund** (`POST /orders/:id/refund`) also returns the returned positions to the warehouse — and any positions already returned by a partial refund are not returned again by a later cancellation.

## Setup

```bash
cp .env.example .env   # edit values (DATABASE_URL, JWT_SECRET)
npm install
npm run build
npm start              # runs migrations, then listens
```

Seed an initial admin account, demo products and (optionally) manager/support accounts:

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=change-me npm run seed
# optional: MANAGER_EMAIL / MANAGER_PASSWORD / SUPPORT_EMAIL / SUPPORT_PASSWORD
```

Defaults for the seed: `admin@example.com` / `change-me-now`, `manager@example.com` / `change-me-now`, `support@example.com` / `change-me-now` (override via env).

## Scripts

| Script          | Description                                   |
| --------------- | --------------------------------------------- |
| `npm run build` | Compile TypeScript to `dist/`                 |
| `npm start`     | Run the server (applies migrations on boot)   |
| `npm run dev`   | Run with ts-node (no build step)              |
| `npm run migrate` | Apply DB migrations only                      |
| `npm run seed`  | Create initial admin + manager/support accounts + demo products |

## API

Base URL: `/api`. Authenticated endpoints expect `Authorization: Bearer <token>`.

### Auth
- `POST /auth/register` — `{ email, password, region }` → `{ user, token }` (201). The created user is always a `customer`; `region` is required (lowercase free-text label, e.g. `moscow`).
- `POST /auth/login` — `{ email, password }` → `{ user, token }`
- `GET /auth/me` — → `{ user }`

### Catalog (public)
- `GET /products?search=<query>&currency=<RUB|USD|EUR>` — list products
- `GET /products/:id` — one product

### Cart (authenticated)
- `GET /cart` — `{ items, total_items, total_by_currency }` (per-currency totals in minor units; a cart may mix currencies — checkout rejects it)
- `POST /cart` — `{ product_id, quantity }` (default 1) — adds to cart (merge). 409 if it would exceed stock.
- `PATCH /cart/:productId` — `{ quantity }` — absolute set; `0` or negative removes the line
- `DELETE /cart/:productId` — remove one line
- `DELETE /cart` — clear the cart

### Orders (authenticated)
- `GET /orders?status=pending|paid|delivered|cancelled&limit=100&offset=0` — own orders (customer), own-region orders (manager, admin), own-region payment-only view (support, `view: "payments"`)
- `POST /orders` — checkout the cart → 201 `{ order }` (status `pending`). Body: `{ "promo_code"?: "SALE20", "delivery_address": { "line": "...", "region": "moscow", "city"?: "..." } }` — `delivery_address` is required; its `region` scopes the order. `promo_code` is optional; unknown codes → 400. 409 with `details.products` when the cart mixes currencies. Customer/admin only. The order's `total_kopecks` is the **discounted** amount (see Discounts); `discount_kopecks` and `promo_code` record the discount.
- `GET /orders/:id` — one order (owner; manager/admin/support own-region only — cross-region → 404; support payment-only view)
- `POST /orders/:id/pay` — buyer chooses the method via `method` (default `"card"`). The charge happens in the order's currency. **Payments can be partial** — send several requests, any mix of gateways. `amount_kopecks` is optional; omitted, the charge covers the remaining balance. Customer (own) and admin only:
  - card: `{ method: "card", cardNumber, expMonth, expYear, cvv, amount_kopecks? }` → `{ order, payment }`
  - PayPal: `{ method: "paypal", payerEmail, amount_kopecks? }` → `{ order, payment }`
  - The order becomes `paid` when the cumulative successful payments reach `total_kopecks`; otherwise it stays `pending` (the `payments` list on the order shows the progress).
  - Fails with 400 for invalid payment data, for an amount above the remaining balance (overpayment forbidden) or an order below the minimum payable amount (100 RUB / 2 USD / 2 EUR); 409 if order is not `pending` or is already fully paid; 403 for manager/support
- `POST /orders/:id/deliver` — mark a `paid` order as `delivered` (admin only). Delivered orders cannot be cancelled.
- `POST /orders/:id/assemble` — mark an order as assembled (admin only). One-way flag: as soon as assembly has started, the order **cannot be cancelled** (paid or unpaid). 409 if already assembled/cancelled/delivered.
- `POST /orders/:id/cancel` — cancel a `pending` or `paid` order (customer: own orders; manager/admin: own region; support: 403). Body: `{ "reason": "..." }` — required, recorded on the order. Returns `{ order, refund, notification }`:
  - pending with no successful payments: stock returned, no refund (`refund: null`).
  - any order with successful payments (partially or fully paid): **the remaining amount of every successful payment is refunded** via its own gateway (`refund: { success: true, reason, refunds: [{ method, amount_kopecks, currency, original_transaction_id, transaction_id }] }`) — i.e. the parts not already refunded by partial refunds.
  - assembly started: 409 — cannot be cancelled (paid or unpaid).
  - delivered: 409 — cannot be cancelled.
  - cancelled: 409 — already cancelled.
  - On success a notification is sent to the buyer (stub sender) with the reason and returned as `{ success, id?, error? }`. The same reason is recorded as `cancel_reason` on the order (visible in any order view).
- `POST /orders/:id/refund` — refund part of an order by returning positions (manager/admin, region-scoped; customer/support: 403). Returns 201 `{ order, refund }`:
  - Body: `{ "items": [{ "product_id": 1, "quantity": 1 }], "reason": "..." }` — `items` is required (non-empty array); `reason` is required (≤ 500 chars).
  - The refund amount is derived from the returned positions with the order's discount taken into account (`subtotal × total / (total + discount)`, floored).
  - Positions returned by a previous partial refund cannot be returned again (400 with `remaining_quantity`); cumulative refunds may not exceed the amount paid (400); cancelled orders: 409; an order with no successful payments: 409.
  - The refund is spread across the order's payments (oldest first, each payment up to its remaining amount) via its own gateway; positions returned to stock; the refund is recorded (`refunds[]` on the order, with per-position items and per-payment allocation — `order.refunds[].allocations[]`).

### Admin (admin role)
- `GET /admin/orders?limit=&offset=` — own-region orders
- `GET /admin/products?currency=<RUB|USD|EUR>` — all products
- `POST /admin/products` — `{ name, description?, price_kopecks, currency?, stock? }` → 201 (`price_kopecks` in minor units; `currency` is `RUB` by default)
- `PATCH /admin/products/:id` — `{ name?, description?, price_kopecks?, currency?, stock? }`
- `DELETE /admin/products/:id` — 204 (409 if referenced by orders)
- `POST /admin/users` — `{ email, password, role: "customer"|"manager"|"support"|"admin", region }` — `region` is required.

### Examples

```bash
# register + login
curl -X POST localhost:3000/api/auth/register -H 'content-type: application/json' \
  -d '{"email":"buyer@example.com","password":"password123","region":"moscow"}'

# add to cart, checkout (with promo code + delivery address), pay with the stub gateway, cancel
TOKEN=<token>
curl -X POST localhost:3000/api/cart -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"product_id":1,"quantity":2}'
curl -X POST localhost:3000/api/orders -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"promo_code":"SALE20","delivery_address":{"line":"ул. Ленина, 1","city":"Москва","region":"moscow"}}'
curl -X POST localhost:3000/api/orders/1/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"card","cardNumber":"4242424242424242","expMonth":"12","expYear":"30","cvv":"123"}'

# pay the same way via PayPal instead
curl -X POST localhost:3000/api/orders/2/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"paypal","payerEmail":"buyer@example.com"}'

# admin marks the order as assembled (cancellation is blocked from this point)
curl -X POST localhost:3000/api/orders/1/assemble -H "Authorization: Bearer $ADMIN_TOKEN"

# admin marks a paid order as delivered (cannot be cancelled afterwards)
curl -X POST localhost:3000/api/orders/1/deliver -H "Authorization: Bearer $ADMIN_TOKEN"

# cancel a fully paid order -> refunds for every successful payment + notification
curl -X POST localhost:3000/api/orders/1/cancel -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"reason":"buyer changed her mind"}'
```

Partial payment example — pay the order in two parts, mixing gateways:

```bash
# first part — card, half the balance (amount_kopecks optional, defaults to remaining)
curl -X POST localhost:3000/api/orders/3/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"card","cardNumber":"4242424242424242","expMonth":"12","expYear":"30","cvv":"123","amount_kopecks":2500}'
# second part — PayPal, the rest
curl -X POST localhost:3000/api/orders/3/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"paypal","payerEmail":"buyer@example.com"}'
```

Partial refund example — a manager returns one position (the order is NOT cancelled):

```bash
# the order was paid in parts; the manager refunds one position of it
curl -X POST localhost:3000/api/orders/3/refund -H "Authorization: Bearer $MANAGER_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"items":[{"product_id":1,"quantity":1}],"reason":"buyer returned one shirt"}'
```

```

### Stub gateway rules

Both gateways validate the currency (`RUB` / `USD` / `EUR`) when it is provided — anything else fails with `invalid_currency`.

Card (`src/services/paymentGateway.ts`):

- Any well-formed 16-digit card passing Luhn + future expiry + 3–4-digit CVV succeeds (e.g. `4242424242424242`).
- `4000000000000002` always declines (`card_declined`).

PayPal (`src/services/paypalGateway.ts`):

- Mirrors the PayPal REST flow in-process: create order → buyer approves → capture (states `CREATED` → `APPROVED` → `COMPLETED`).
- Amount and currency are validated (`invalid_amount` / `invalid_currency`); `payerEmail` must be a valid email.
- `declined@example.com` declines at the approve step (`buyer_declined_payment`); all other emails succeed.

Refunds (`refundCard` / `refundPaypalCapture`) — same shape for both gateways:

- Transaction id must be well-formed (`txn_...` / `paypal_capture_...`) and the amount must be > 0, otherwise `unknown_transaction` / `invalid_amount`.
- Any transaction id containing `decline` always fails (`refund_declined`); otherwise a refund succeeds with a new id (`txn_refund_...` / `paypal_refund_...`).

Notification (`src/services/notificationService.ts`):

- Stub sender: validates the recipient email and logs the message (`[notify] to=... subject=... id=notif_...`); returns `{ success, id }`.

## Project layout

```
src/
  index.ts          entry point: migrate → createApp → listen
  app.ts            Express wiring
  config.ts         env configuration
  db.ts             pg pool + transaction helper
  db/migrate.ts     idempotent migrations
  db/seed.ts        initial admin + manager/support accounts + demo products
  errors.ts         HttpError helpers
  middleware/       JWT auth, role guard, error handler
  routes/           auth, catalog, cart, orders, admin
  services/         auth, cart, catalog, orders (checkout/pay/refund/cancel/deliver), stub payment gateways,
                    notification stub
  utils/            asyncHandler, id parsing, currency normalization, discounts
```

## Notes

- All monetary amounts are stored and transmitted as integer **minor units** (kopecks in RUB, cents in USD/EUR) — BIGINT in Postgres, returned as numbers in JSON.
- Regions: every user carries a free-text region (normalized: trimmed, lowercased, whitespace collapsed, ≤ 60 chars). Every order carries a delivery region, taken from the `delivery_address` passed at checkout (`line` + optional `city` + `region`). Ops roles (manager/admin/support) see only orders in their region — cross-region access returns 404. The seed creates admin/manager/support with `ADMIN_REGION` / `MANAGER_REGION` / `SUPPORT_REGION` (default `unknown`).
- Currencies: `RUB`, `USD`, `EUR` (everything else is rejected with 400). Order currency is inherited from its products; all items in an order share the order's currency and both payment and refund happen in that currency.
- Minimum payable order amount: 100 RUB / 2 USD / 2 EUR — payment below the threshold is rejected with 400 (the order stays `pending`).
- Discounts are applied at checkout: 10% above 5000 RUB (equivalent 100 USD / 100 EUR), 20% for the `SALE20` promo code, never stacking, capped at 50%. `total_kopecks` is the discounted amount; payment, refund and the minimum-payment rule all use it.
- Migrations are idempotent and run automatically on boot.
- The payment gateways (card and PayPal) and the notification sender are **not** real providers — they are deliberately deterministic stubs for development and tests.
- Order lifecycle: `pending` → `paid` → `delivered`, with an assembly gate (`assembly_started_at`, set by the admin via `/assemble`). Orders can be paid in parts — `pending` means "not fully paid"; the `payments` list on an order shows partial payments. `pending` (no payments) → `cancelled` (no refund); `pending`/`paid` with payments → `cancelled` (refund of the remaining payments + stock, buyer notified). Neither order can be cancelled once assembly has started, and `delivered`/`cancelled` orders are terminal. Every cancellation records a required `cancel_reason`.
- Partial payments: an order is paid when the sum of successful payments (card and/or PayPal) reaches its `total_kopecks`. Overpayment is forbidden. The minimum-payment rule still applies to the order as a whole (100 RUB / 2 USD / 2 EUR, in the order's currency, after the discount).
- Partial refunds: a manager/admin can refund part of an order (`POST /orders/:id/refund`) without cancelling it — by returning positions. The refund amount is scaled by the order's discount (`subtotal × total / (total + discount)`, rounded down). Multiple refunds per order are allowed — the cumulative total may not exceed the amount paid (both card and PayPal payments count). Positions returned by a refund go back to the warehouse, and positions already returned by a partial refund are not returned again by a later cancellation. The refund is spread across the order's payments (oldest first, each up to its remaining amount) — the same allocation rule is used by cancellation refunds. Refunds are recorded in `order_refunds` (per-position items + per-payment allocation) and shown on the order as `refunds[]`.
