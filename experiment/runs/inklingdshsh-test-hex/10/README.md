# Online Store — Order Management Service

A backend service for managing an online store: catalog, cart, orders, card & PayPal payments, delivery, refunds.
Built with Node.js + TypeScript + Express + PostgreSQL, organized in a hexagonal
(ports and adapters) architecture. All prices are stored in minor units (integer,
1.00 RUB = 100 kopecks) and every product carries a currency: **RUB** (default), **USD** or **EUR**.

## Architecture

```
src/
  contexts/            # Bounded contexts — each is self-contained
    users/             # registration, login (buyer/manager/support/admin roles)
    catalog/           # products (name, priceKopecks, stock, currency)
    orders/            # cart, order placement, assembly, delivery, cancellation (with refunds), order visibility
    payments/          # card & PayPal payments, refunds through the same providers
  shared/              # framework-agnostic errors + transaction port
  infrastructure/      # adapters, nothing in here leaks into the domain
    persistence/       # PostgreSQL repositories + transaction manager
    http/              # Express app, controllers, auth middleware (thin)
    auth/              # scrypt password hasher, HMAC token service
    payments/          # stub card & PayPal gateways (charge, refund, paypal capture, refundCapture)
    notifications/     # stub notification service
  composition.ts       # composition root: wires ports to adapters
  server.ts            # entry point
  scripts/seed.ts      # admin + sample data (idempotent)
test/                  # unit tests (in-memory ports) + HTTP smoke test + PG integration test
```

Rules enforced by the structure:
- Contexts never import each other's repositories — cross-context calls go through
  explicit interfaces (e.g. `StockService` from the catalog context, `OrderService`
  for payments, both implemented in infrastructure).
- Use cases are plain classes independent of Express / pg; controllers only translate
  HTTP ↔ use cases.
- Repositories are interfaces; PostgreSQL implementations live in `infrastructure/`.
- Multi-step writes run inside a `TransactionManager` unit of work (atomic stock
  decrement + order creation + cart clear).

## Setup

```bash
npm install
export DATABASE_URL=postgres://user:pass@host:port/dbname   # required
npm run build
npm start          # listens on $PORT (default 8080)
npm run seed       # creates admin/manager/support accounts (+ sample products) — staff is never created via the public API
```

Optional: `AUTH_SECRET` (defaults to a dev-only secret — set it in production).
`ADMIN_EMAIL` / `ADMIN_PASSWORD`, `MANAGER_EMAIL` / `MANAGER_PASSWORD` and
`SUPPORT_EMAIL` / `SUPPORT_PASSWORD` control the seed credentials (defaults:
admin@example.com, manager@example.com, support@example.com). Staff accounts also get a
region — `ADMIN_REGION` / `MANAGER_REGION` / `SUPPORT_REGION` (all default `Moscow`).
`npm run seed` backfills the region of an existing staff account that has none and
prints the backfill.

## Roles

| Role | See orders | See payments | Cancel orders |
|------|-----------|--------------|----------------|
| buyer | own only | own only | own only |
| manager | orders in own region | own only* | orders in own region |
| support | own only | payments for orders in own region | — |
| admin | orders in own region | payments for orders in own region | orders in own region |

* — manager is not a payments viewer; the payments endpoint still applies the
owner / support / admin rules (so a manager viewing another buyer's payments gets 403).

Rules enforced in the use cases: every order-visibility check goes through
`canViewAllOrders`, every payment-history check through `canViewAllPayments`, and order
cancellation (with refund when the order is paid) through `canCancelAnyOrder`. Buyers
may cancel their own orders (refund included); managers and admins may cancel orders in
**their own region**; nobody else can cancel another buyer's order. Support is a
payment-read helper — their region filters which orders' payments they can read. Staff
accounts are provisioned out-of-band by the seed script (never via the public API) and
carry the region described below.

## Regions

Every user carries a `region` (`users.region`, free text, trimmed, ≤ 100 characters);
the public registration API accepts it as an optional `region` field, and the seed script
assigns one to staff accounts (`ADMIN_REGION` / `MANAGER_REGION` / `SUPPORT_REGION`,
default `Moscow`). Buyers do not need a region to place or see their own orders — their
visibility is unaffected by it.

Every order carries a `deliveryRegion`, derived from the **delivery address** the buyer
specifies at checkout (`POST /api/orders`, body `{ "deliveryAddress": { "region": "...", "city?": "...", "street?": "...", "building?": "..." } }` — the address is required and `region` is required). Only the region is stored on the order; the optional address fields are validated but discarded. Region matching is trimmed and case-insensitive (`Moscow` = `moscow`). A staff member with no region sees nothing; an order with no delivery region is visible to nobody in staff.

Access rules are region-scoped:

- **Manager / admin** — list and read orders in their own region; cancel orders in their own region (with refund when paid). A different region → `403`, not visible in listings.
- **Support** — list and read payments of orders in their own region only.
- **Buyer** — still sees only their own orders, regardless of region.

## API (all except register/login/health require `Authorization: Bearer <token>`)

| Method | Path | Role | Description |
|--------|------|------|-------------|
| POST | /api/auth/register | public | Create buyer `{ email, password, region? }` (409 on duplicate email) |
| POST | /api/auth/login | public | Login → `{ token, user }` |
| GET | /api/auth/me | any | Current user |
| GET | /api/products | any | List products with price, stock & currency |
| POST | /api/products | admin | Create product `{ name, priceKopecks, stock, currency? }` (currency: RUB \| USD \| EUR, default RUB) |
| PATCH | /api/products/:id | admin | Update `{ name?, priceKopecks?, stock?, currency? }` |
| GET | /api/cart | any | Current cart |
| POST | /api/cart/items | any | `{ productId, quantity }` (409 when beyond stock) |
| DELETE | /api/cart/items/:productId | any | Remove from cart |
| POST | /api/orders | any | Place order from cart → `201 Order` (atomic stock deduction; **required body** `{ "deliveryAddress": { "region": "...", "city?": "...", "street?": "...", "building?": "..." }, "promoCode"?: "SALE20" }` — `400 validation_error` when the address is missing, its region is missing/not a string, or the promo code is unknown) |
| GET | /api/orders | any | Buyer: own orders; manager/admin: orders in own region |
| GET | /api/orders/:id | owner + manager/admin | One order — 404 if missing, 403 when the viewer's region does not match the order's delivery region |
| POST | /api/orders/:id/refund | manager/admin (in-region) | Partial refund — body `{ "items": [{ "productId": "...", "quantity": 1 }], "reason": "..." }` (`201`, `{ order, items, amountKopecks, refunds }`); returns part of the items (stock goes back), spreads the discounted refund amount across the succeeded payments; the order stays `pending_payment`/`paid` |
| POST | /api/orders/:id/cancel | owner + manager/admin (in-region) | Cancel the order (**requires `{ "reason": "..." }`**), return stock — an order with succeeded payments is refunded through the same providers that were used to pay (stub gateways); the reason is stored in the refund rows and sent to the buyer in the notification; response `{ order, refunds }` |
| POST | /api/orders/:id/assembly/start | admin | Mark assembly as started (409 once started / on cancelled/delivered orders) — cancellation becomes impossible from this point on |
| POST | /api/orders/:id/deliver | admin | Mark a paid order delivered (409 if pending/cancelled/already delivered) |
| POST | /api/orders/:id/pay | buyer | Card or PayPal payment — body `{ "method": "card" \| "paypal", "amountKopecks"?: <positive integer> }` (stub gateway; **partial payments** — defaults to the remaining balance, 400 when it exceeds the balance or the order is below the minimum amount for its currency) |
| GET | /api/orders/:id/payments | owner + support/admin (in-region) | Payment history of the order |

## Multi-currency

- Every product has a `currency` (`RUB`, `USD` or `EUR`, default `RUB`) set at creation
  and changeable in updates.
- An order never mixes currencies: placement fails with `400 validation_error` when the
  cart contains products in different currencies. The order records the single currency
  and its total stays in that currency's minor units.
- Payment and refund always use the order's currency (derived, never chosen by the
  buyer — the buyer only picks the method). The card gateway and the PayPal gateway
  receive the amount together with the currency.

## Discounts

The order total is the subtotal (sum of `price × quantity` over the cart items, in the order's currency) minus a single discount:

- **+10%** when the subtotal is greater than **5 000.00** (500 000 minor units, in the order's currency);
- **+20%** when the buyer enters the promo code **SALE20** at checkout (`POST /api/orders` body `{ "promoCode": "SALE20" }`);
- the **larger** discount applies — discounts do not stack;
- the discount may never exceed **50%** of the subtotal;
- the amount is rounded down, never more generous than the percentage.

The order stores `subtotalKopecks`, `discountKopecks`, `promoCode` (normalized, `null` when none) and `totalKopecks` (subtotal − discount). Placement fails with `400 validation_error` for unknown/non-string promo codes and before any stock is touched. Payment, refund and the minimum-payable rule all work with the final `totalKopecks` (the post-discount amount).

## Partial payments

An order can be paid in several payments, through different providers. A payment defaults to the
remaining balance (`totalKopecks` minus the sum of succeeded payments); pass `amountKopecks` to charge a
smaller installment.

- The charged amount must be a positive integer and **may not exceed the remaining balance** (overpayment is rejected, `400 validation_error`).
- The order stays `pending_payment` until the sum of succeeded payments is **≥ the order total**, then it becomes `paid` (with `paidAt` set).
- Cancelling an order refunds **every** succeeded payment through the provider that was used to pay it — one refund row per payment, with the cancellation reason — and returns stock. If any refund is declined, nothing is recorded and the order is not cancelled.
- The minimum-payable rule still applies to the order total (see below), not to individual installments.

## Partial refunds (item-level)

A manager or an admin can return part of the order's items without cancelling it:

- `POST /api/orders/:id/refund` with `{ "items": [{ "productId": "...", "quantity": 1 }], "reason": "..." }` — `201` with `{ order, items, amountKopecks, refunds }`. Only manager/admin roles, only for orders in their own region (`403` otherwise; buyers and support always `403`). Reason required.
- The order must not be cancelled, delivered or in assembly (`409`).
- The refund amount is the returned items' subtotal adjusted by the order's discount (`floor(returnedSubtotal × totalKopecks / subtotalKopecks)`), rounded down, never negative.
- Refunded items return to stock. The same item is never refunded twice — the remaining quantity per item is what can be refunded.
- Several refunds may be recorded for one order, but the total never exceeds what was paid — `400 validation_error` otherwise.
- The amount is spread across the succeeded payments, earliest first (FIFO), one refund row per payment, through the same provider that was used to pay; each row carries the item breakdown, the currency and the reason.
- Cancelling an order after partial refunds still works: only the remaining payments are refunded and only the remaining stock is returned (no double refund or double stock).

## Minimum payable amount

An order cannot be paid if its total is below the minimum for its currency:
**100.00 RUB** (10 000 minor units) · **2.00 USD** (200 minor units) · **2.00 EUR** (200 minor units).
The check runs in the payments context, before any payment record is written, for both
card and PayPal. A below-minimum order is created and stays `pending_payment` — the buyer
gets `400 validation_error`, nothing is charged and no payment row is created.

## Order lifecycle & refunds

`pending_payment → paid → delivered`, with `cancelled` reachable from `pending_payment` or `paid` — but only while assembly has not started. Note that `pending_payment` now covers both fully unpaid and partially paid orders (any pending order is cancellable).
- **Assembly**: an admin marks assembly as started via `POST /api/orders/:id/assembly/start`.
  The marker (`assemblyStartedAt`) does not change the status — it only forbids cancellation.
  Once set, the order cannot be cancelled, paid or unpaid (`409 assembly has already started`).
- **Cancellation reason**: every cancellation carries a required reason (`{ "reason": "..." }`,
  1–500 characters) passed by the caller. It is stored in the refund rows and included in the
  buyer notification.
- Cancellation of a never-paid order simply returns stock (no refund).
- Cancellation of a paid or partially paid order **refunds every remaining succeeded payment through the
  same provider** that was used to pay (card gateway → `refund`, PayPal capture → `refundCapture`),
  records one refund row per payment (with the reason), returns stock, and sends the buyer a
  cancellation notification (stub service, `StubNotificationService` records what it would send).
  Delivery (`delivered`) is an admin-only fulfillment action and cannot be cancelled.
- Payment rows stay `succeeded` after refund — the refunds table is the source of truth.

## Tests

```bash
npm test
```

- `test/*.test.ts` — unit/behavior tests against in-memory ports (no database needed)
- `test/http.test.ts` — HTTP end-to-end smoke test on an ephemeral server
- `test/integration/pg.test.ts` — integration test against a dedicated `ishsh_hex_test`
  database (created automatically; the app database is never touched). Skipped if
  `DATABASE_URL` is not set.

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run the service |
| `npm run seed` | Seed admin/manager/support accounts + sample products |
| `npm test` | Run the full test suite |
