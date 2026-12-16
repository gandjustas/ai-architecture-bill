# Order Service

A web service for managing an online store's orders — Node.js + TypeScript + Express + PostgreSQL.

## Features

- **Authentication & authorization** — email/password registration (always creates a *customer*), login, JWT bearer tokens, roles: `customer` and `admin`. Admins create other admins via the admin API.
- **Product catalog** — price in **minor units** (kopecks for RUB, cents for USD/EUR) with currency `RUB`/`USD`/`EUR`, and warehouse stock, public read access.
- **Multi-currency** — products carry a currency; a single order cannot mix products from different currencies (`409` at checkout); payment and refund always happen in the order's currency.
- **Shopping cart** — per-user cart with quantity merge/set/remove/clear and stock validation.
- **Order checkout** — transactional: locks products → validates stock → decrements stock → creates order (status `pending`) with price snapshot → clears cart.
- **Payment** — the buyer chooses the method per order: card charge (`src/services/paymentGateway.ts`) or PayPal (`src/services/paypalGateway.ts`), both deliberately deterministic stubs. Successful payment flips the order to `paid`. Known test cases decline deterministically.
- **Delivery** — an admin marks a `paid` order as `delivered`. Delivered orders can no longer be cancelled.
- **Cancellation** — pending orders are cancelled with stock returned (no refund); paid orders are cancelled with a **refund issued through the same provider** that handled the payment (card or PayPal), plus stock returned and a buyer notification (stub sender). Delivered and already-cancelled orders cannot be cancelled.
- **Order visibility** — customers see their own orders, admins see all orders (with `?status=` filter).

### Stock semantics

Stock is reserved at checkout time. The order is created in `pending` state; only the `paid`/`delivered`/`cancelled` transitions change anything afterwards. Cancelling an order returns the reserved units to the warehouse — immediately for `pending` orders and together with the refund for `paid` orders.

## Setup

```bash
cp .env.example .env   # edit values (DATABASE_URL, JWT_SECRET)
npm install
npm run build
npm start              # runs migrations, then listens
```

Seed an initial admin account and demo products:

```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD=change-me npm run seed
```

Defaults for the seed: `admin@example.com` / `change-me-now` (override via env).

## Scripts

| Script          | Description                                   |
| --------------- | --------------------------------------------- |
| `npm run build` | Compile TypeScript to `dist/`                 |
| `npm start`     | Run the server (applies migrations on boot)   |
| `npm run dev`   | Run with ts-node (no build step)              |
| `npm run migrate` | Apply DB migrations only                      |
| `npm run seed`  | Create initial admin + demo products          |

## API

Base URL: `/api`. Authenticated endpoints expect `Authorization: Bearer <token>`.

### Auth
- `POST /auth/register` — `{ email, password }` → `{ user, token }` (201). The created user is always a `customer`.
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
- `GET /orders?status=pending|paid|delivered|cancelled&limit=100&offset=0` — own orders (admins: all)
- `POST /orders` — checkout the cart → 201 `{ order }` (status `pending`). 409 with `details.products` when the cart mixes currencies.
- `GET /orders/:id` — one order (owner or admin)
- `POST /orders/:id/pay` — buyer chooses the method via `method` (default `"card"`). The charge happens in the order's currency:
  - card: `{ method: "card", cardNumber, expMonth, expYear, cvv }` → `{ order, payment }`
  - PayPal: `{ method: "paypal", payerEmail }` → `{ order, payment }`
  - Fails with 400 for invalid payment data; 409 if order is not `pending`
- `POST /orders/:id/deliver` — mark a `paid` order as `delivered` (admin only). Delivered orders cannot be cancelled.
- `POST /orders/:id/cancel` — cancel a `pending` or `paid` order. Returns `{ order, refund, notification }`:
  - pending: stock returned, no refund (`refund: null`).
  - paid: refund via the original gateway (card or PayPal) in the order's currency (`refund: { transactionId, method, currency }`).
  - delivered: 409 — cannot be cancelled.
  - cancelled: 409 — already cancelled.
  - On success a notification is sent to the buyer (stub sender) and returned as `{ success, id?, error? }`.

### Admin (admin role)
- `GET /admin/orders?limit=&offset=` — all orders
- `GET /admin/products?currency=<RUB|USD|EUR>` — all products
- `POST /admin/products` — `{ name, description?, price_kopecks, currency?, stock? }` → 201 (`price_kopecks` in minor units; `currency` is `RUB` by default)
- `PATCH /admin/products/:id` — `{ name?, description?, price_kopecks?, currency?, stock? }`
- `DELETE /admin/products/:id` — 204 (409 if referenced by orders)
- `POST /admin/users` — `{ email, password, role: "admin"|"customer" }`

### Examples

```bash
# register + login
curl -X POST localhost:3000/api/auth/register -H 'content-type: application/json' \
  -d '{"email":"buyer@example.com","password":"password123"}'

# add to cart, checkout, pay with the stub gateway, cancel
TOKEN=<token>
curl -X POST localhost:3000/api/cart -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"product_id":1,"quantity":2}'
curl -X POST localhost:3000/api/orders -H "Authorization: Bearer $TOKEN"
curl -X POST localhost:3000/api/orders/1/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"card","cardNumber":"4242424242424242","expMonth":"12","expYear":"30","cvv":"123"}'

# pay the same way via PayPal instead
curl -X POST localhost:3000/api/orders/2/pay -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"method":"paypal","payerEmail":"buyer@example.com"}'

# admin marks a paid order as delivered (cannot be cancelled afterwards)
curl -X POST localhost:3000/api/orders/1/deliver -H "Authorization: Bearer $ADMIN_TOKEN"

# cancel a paid order -> refund via the original gateway + notification
curl -X POST localhost:3000/api/orders/1/cancel -H "Authorization: Bearer $TOKEN"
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
  db/seed.ts        initial admin + demo products
  errors.ts         HttpError helpers
  middleware/       JWT auth, role guard, error handler
  routes/           auth, catalog, cart, orders, admin
  services/         auth, cart, catalog, orders (checkout/cancel/deliver), stub payment gateways,
                    notification stub
  utils/            asyncHandler, id parsing, currency normalization
```

## Notes

- All monetary amounts are stored and transmitted as integer **minor units** (kopecks in RUB, cents in USD/EUR) — BIGINT in Postgres, returned as numbers in JSON.
- Currencies: `RUB`, `USD`, `EUR` (everything else is rejected with 400). Order currency is inherited from its products; all items in an order share the order's currency and both payment and refund happen in that currency.
- Migrations are idempotent and run automatically on boot.
- The payment gateways (card and PayPal) and the notification sender are **not** real providers — they are deliberately deterministic stubs for development and tests.
- Order lifecycle: `pending` → `paid` → `delivered`. `pending` → `cancelled` (no refund); `paid` → `cancelled` (refund + stock, buyer notified). `delivered` is terminal.
