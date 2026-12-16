# Shop orders service

Node.js + TypeScript + Express + PostgreSQL. Prices are integers in kopecks.

    npm install
    npm run build
    DATABASE_URL=postgres://... JWT_SECRET=... PORT=4211 npm start
    npm test            # needs DATABASE_URL (a disposable database: tests truncate all tables)

Tables are created on startup. Set `ADMIN_EMAIL` / `ADMIN_PASSWORD` to create an admin
account at startup (public registration always creates customers).

## API (JSON, `Authorization: Bearer <token>`)

- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
- `GET /products`, `GET /products/:id` (public); admin: `POST /products`, `PATCH /products/:id`, `DELETE /products/:id`
- `GET /cart`, `POST /cart/items {productId, quantity}`, `PUT /cart/items/:productId {quantity}`, `DELETE /cart/items/:productId`, `DELETE /cart`
- `POST /orders` - checkout the cart, deducts stock
- `GET /orders` (own; admin: all, filters `status`, `userId`), `GET /orders/:id`
- `POST /orders/:id/pay` - pays (part of) an order, see "Partial payments" below; the buyer picks the method: `{method: "card", card: {number, expMonth, expYear, cvc}}` (a missing method means card) or `{method: "paypal", paypal: {email}}`. Both providers are stubs (card `4000000000000002` and payer `declined@paypal.test` are declined with 402). PayPal flow: create order, then capture; amounts are sent as decimal strings in RUB.
- `POST /orders/:id/deliver` - admin only; paid -> delivered
- `POST /orders/:id/cancel` - owner or admin; pending or paid orders only (delivered/cancelled -> 409). A paid order is refunded through the provider it was paid with (card gateway or PayPal capture refund); if the provider fails or declines the refund the order stays paid (502). Stock is returned and the customer is notified (notifier is a stub that logs).

Order statuses: `pending`, `paid`, `delivered`, `cancelled`. Orders list `payments` and `refunds`.

## Currencies

Products have a `currency` (`RUB` default, `USD`, `EUR`); `priceKopecks` is in minor units of that currency
(kopecks / cents). A cart and an order hold one currency only (`409 currency_mismatch` otherwise, also at checkout
if an admin re-denominated a product). Changing a product's currency via `PATCH` requires a new `priceKopecks`.
Orders, payments and refunds carry `currency`; card and PayPal charges and refunds are made in the order's currency.

## Roles

`customer` (default for registration), `manager`, `support`, `admin`. Roles are assigned by an admin
(`GET /users`, `PUT /users/:id/role {role}`); the role is read from the database on every request, so a change
applies immediately.

| | customer | manager | support | admin |
|---|---|---|---|---|
| own orders (create, pay, cancel) | yes | yes | yes, but cannot cancel a *paid* one (that is a refund) | yes |
| see all orders | - | yes (without payment/refund details of other people's orders) | - | yes |
| cancel any order (refund) | - | - | - | yes |
| mark delivered, manage catalog and roles | - | - | - | yes |
| payments `GET /payments`, `GET /payments/:id` | own | - | all (read-only, with refunds) | all |

## Minimum payable amount

An order whose total is below 100 RUB / 2 USD / 2 EUR cannot be paid (`409 amount_below_minimum`, the payment
provider is not contacted); such an order can still be cancelled. Exactly the minimum is payable.

## Picking (assembly) and cancellation rules

- `POST /orders/:id/start-picking` (admin only) sets `pickingStartedAt`; allowed once, for pending or paid orders.
- `POST /orders/:id/cancel {reason}` - `reason` (1..500 chars) is required. A pending or paid order can be cancelled
  only while picking has not started (`409 order_picking_started` afterwards, for everybody including admin).
  The reason is stored on the order (`cancelReason`, `cancelledBy`) and on the refund, passed to the provider
  (PayPal `noteToPayer`) and included in the customer notification.

## Discounts

`POST /orders` accepts an optional `{promoCode}`. `subtotalKopecks` (sum of price x quantity) minus the discount is
`totalKopecks`, which is what is paid, refunded and compared with the minimum payable amount.
- subtotal strictly greater than 5000 RUB: 10% (assumption: 100 USD / 100 EUR for those currencies, same rate as the
  minimum amount rule);
- promo code `SALE20` (case-insensitive): 20%; an unknown code is a 400;
- discounts do not stack (the larger applies) and never exceed 50% of the subtotal;
- the discount is rounded down to a whole kopeck/cent. The order shows `discountKopecks`, `discountPercent`,
  `discountType` (`volume` | `promo`) and `promoCode`.

## Partial payments

An order can be paid with several payments, also by different methods: `POST /orders/:id/pay` takes an optional
`amountKopecks` (minor units of the order currency; default = the whole remaining amount). The order stays `pending`
until the sum of successful payments reaches `totalKopecks`, then it becomes `paid`. A payment above the remaining
amount is rejected (`409 overpayment`). Orders expose `paidKopecks`, `remainingKopecks` and `refundedKopecks`.
The minimum payable amount applies to the order total, not to each part.

Cancelling refunds every successful payment through its own provider (one refund per payment). If a refund fails
midway, the finished refunds stay recorded, the order is not cancelled (`502 refund_failed`), no further payments,
picking or delivery are accepted (`409 cancellation_in_progress`) and a retry of the cancellation refunds only the
payments that are still unrefunded.

## Regions

Users have a `region` (assigned by an admin with `PUT /users/:id/region {region | null}`, or given at registration);
regions are compared case-insensitively and stored lower-case. `POST /orders` now requires
`shippingAddress: {region, city, street, postalCode?}`; the order's `shippingRegion` is taken from it.

- customer: only their own orders (and payments);
- manager and admin: orders delivered to their own region (plus their own orders); an admin cancels, starts picking and
  delivers only orders of their region (others look non-existent, 404); managers still cannot cancel others' orders;
- support: payments of orders of their own region (plus their own); the same for admin payments; managers have none;
- a staff member without a region sees only their own orders/payments; an admin cannot change their own region
  (`ADMIN_REGION` sets the region of the admin created at startup). Orders placed before regions existed have no region.

## Partial refunds

- `POST /orders/:id/refunds {items: [{productId, quantity}], reason}` - manager or admin of the order's region
  (customers and support get 403, other regions 404). The order must be `paid` or `delivered` and stays so.
  Several refunds per order are possible; one request may list several products.
- Amount = the value of the returned items minus the order discount. Rounding is cumulative
  (`net(all returned so far) - net(previously returned)`, `net(G) = G - floor(G * discountPercent / 100)`), so the
  refunds of all items add up to exactly `totalKopecks` and never exceed what was paid (`409 refund_exceeds_paid`).
  More units than bought and not yet returned: `409 refund_exceeds_item`; an unknown product: 400.
- The returned units go back to stock (`returnedQuantity` on order items). Orders list `returns` (id, status,
  `amountKopecks`, `refundedKopecks`, `outstandingKopecks`, items, reason, `createdBy`).
- With several payments the amount is taken from them in payment order (oldest first, up to what each one still
  holds), each refund goes through the provider of that payment.
- Provider failure: nothing refunded yet -> return `failed`, the items are not returned (`502 refund_failed`, retry
  freely); refunded partly -> return `incomplete`, the finished refunds stay, items are returned
  (`502 refund_incomplete`) and `POST /orders/:id/refunds/:returnId/complete` refunds only the outstanding amount.
  While a return is incomplete, new refunds and cancelling are `409 refund_incomplete`.
- Cancelling after partial refunds refunds only the remainder and restocks only the units not returned before.
- The customer is notified of every completed refund.
