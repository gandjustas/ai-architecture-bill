# Order Service

A web service for managing an online store's orders — Node.js + TypeScript + Express + PostgreSQL.

## Features

- **Authentication & authorization** — email/password registration (always creates a *customer*), login, JWT bearer tokens, roles: `customer` and `admin`. Admins create other admins via the admin API.
- **Product catalog** — price in **kopecks** (1 RUB = 100 kopecks) and warehouse stock, public read access.
- **Shopping cart** — per-user cart with quantity merge/set/remove/clear and stock validation.
- **Order checkout** — transactional: locks products → validates stock → decrements stock → creates order (status `pending`) with price snapshot → clears cart.
- **Payment** — the buyer chooses the method per order: card charge (`src/services/paymentGateway.ts`) or PayPal (`src/services/paypalGateway.ts`), both deliberately deterministic stubs. Successful payment flips the order to `paid`. Known test cases decline deterministically.
- **Cancellation** — only unpaid (`pending`) orders can be cancelled; reserved stock is returned to the warehouse and the order is marked `cancelled`.
- **Order visibility** — customers see their own orders, admins see all orders (with `?status=` filter).

### Stock semantics

Stock is reserved at checkout time. The order is created in `pending` state; only the `paid`/`cancelled` transitions change anything afterwards. Cancelling a `pending` order returns the reserved units to the warehouse.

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
- `GET /products?search=<query>` — list products
- `GET /products/:id` — one product

### Cart (authenticated)
- `GET /cart` — `{ items, total_kopecks, total_items }`
- `POST /cart` — `{ product_id, quantity }` (default 1) — adds to cart (merge). 409 if it would exceed stock.
- `PATCH /cart/:productId` — `{ quantity }` — absolute set; `0` or negative removes the line
- `DELETE /cart/:productId` — remove one line
- `DELETE /cart` — clear the cart

### Orders (authenticated)
- `GET /orders?status=pending|paid|cancelled&limit=100&offset=0` — own orders (admins: all)
- `POST /orders` — checkout the cart → 201 `{ order }` (status `pending`)
- `GET /orders/:id` — one order (owner or admin)
- `POST /orders/:id/pay` — buyer chooses the method via `method` (default `"card"`):
  - card: `{ method: "card", cardNumber, expMonth, expYear, cvv }` → `{ order, payment }`
  - PayPal: `{ method: "paypal", payerEmail }` → `{ order, payment }`
  - Fails with 400 for invalid payment data; 409 if order is not `pending`
- `POST /orders/:id/cancel` — cancel a `pending` order; stock is returned

### Admin (admin role)
- `GET /admin/orders?limit=&offset=` — all orders
- `GET /admin/products` — all products
- `POST /admin/products` — `{ name, description?, price_kopecks, stock? }` → 201 (`price_kopecks` in kopecks)
- `PATCH /admin/products/:id` — `{ name?, description?, price_kopecks?, stock? }`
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

curl -X POST localhost:3000/api/orders/1/cancel -H "Authorization: Bearer $TOKEN"
```

### Stub gateway rules

Card (`src/services/paymentGateway.ts`):

- Any well-formed 16-digit card passing Luhn + future expiry + 3–4-digit CVV succeeds (e.g. `4242424242424242`).
- `4000000000000002` always declines (`card_declined`).

PayPal (`src/services/paypalGateway.ts`):

- Mirrors the PayPal REST flow in-process: create order → buyer approves → capture (states `CREATED` → `APPROVED` → `COMPLETED`).
- Amount and currency are validated (`invalid_amount` / `invalid_currency`); `payerEmail` must be a valid email.
- `declined@example.com` declines at the approve step (`buyer_declined_payment`); all other emails succeed.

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
  services/         auth, cart, catalog, orders (transactional checkout), stub payment gateways
  utils/            asyncHandler, id parsing
```

## Notes

- All monetary amounts are stored and transmitted as integer **kopecks** (BIGINT in Postgres, returned as numbers in JSON).
- Migrations are idempotent and run automatically on boot.
- The payment gateways (card and PayPal) are **not** real PSPs — they are deliberately deterministic stubs for development and tests.
