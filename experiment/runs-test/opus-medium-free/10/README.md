# Order service

Node.js + TypeScript + Express + PostgreSQL. Prices are stored as integers in minor units (kopecks / cents):
the `*Kopecks` fields always go together with a `currency` (`RUB`, `USD`, `EUR`; default `RUB`).

Multi-currency rules: a product has one price currency; the cart and the order hold products of a single
currency (`409 currency_mismatch` otherwise); the order's currency is used for the card charge, the PayPal
order/capture and any refund.

Discounts (`src/pricing.ts`): order `totalKopecks = subtotalKopecks − discountKopecks`, where the subtotal is
Σ price × quantity. 10% if the subtotal is above 5000 RUB (100 USD / 100 EUR, same 50:1 equivalent as the payment
minimum); 20% with promo code `SALE20` passed at checkout (`POST /orders {promoCode}`; unknown code →
`400 invalid_promo_code`). Discounts don't stack — the larger applies — and never exceed 50% of the subtotal; the
discount is rounded down to whole kopecks/cents. Payments, refunds and the minimum rule use the discounted total.

Minimum payment: an order whose total is below 100 RUB / 2 USD / 2 EUR cannot be paid by any method
(`422 amount_below_minimum`, see `MIN_PAYMENT_AMOUNT` in `src/currency.ts`); it can still be cancelled.

```
npm install
npm run build
DATABASE_URL=postgres://... JWT_SECRET=... ADMIN_EMAIL=admin@shop.ru ADMIN_PASSWORD=... ADMIN_REGION=MOW PORT=4202 npm start
npm test   # uses DATABASE_URL
```

Admin is created on startup from ADMIN_EMAIL / ADMIN_PASSWORD (region from ADMIN_REGION); self-registration always
creates a customer (optional `region`).

## Roles (see `src/permissions.ts`)
| role | permissions |
|---|---|
| customer | shop: cart, checkout, pay and cancel **own** orders, see own orders and their payments |
| manager | see orders **of their region**, refund some of their items (partial refund); cannot cancel others' orders, no payments |
| support | see payments and refunds of orders **of their region** (`GET /payments`, `GET /orders/:id/payments`); cannot cancel, so cannot refund |
| admin | orders and payments **of their region**: cancel them (with refund), partial refunds, start assembly, deliver; products, user roles and regions |

Admins assign roles with `PUT /users/:id/role {role}` (`GET /users` lists users). The role is re-read
from the DB on each request, so changes apply to existing tokens immediately.

## Regions
- Every user has an optional `region` (code of 2–16 letters/digits/dashes, stored uppercase, e.g. `MOW`, `SPB`).
- Every order has a shipping region taken from the shipping address the buyer enters at checkout
  (`shippingAddress.region`); it is stored with the address and never changes.
- Staff (manager, support, admin) see and act only on orders whose shipping region equals their own region;
  orders of other regions answer 404 as if they did not exist. Staff without a region see nothing.
  Orders created before regions existed have no region and are out of every staff scope (owners still see them).
- Customers still see only their own orders, in any region.
- Admins set a user's region with `PUT /users/:id/region {region}` (`null` clears it; not their own region).
  Like the role, the region is re-read from the DB on every request.

## API (JSON, `Authorization: Bearer <token>`)
- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
- `GET /products`, `GET /products/:id`; admin: `POST /products {name, priceKopecks, currency?, stock}`, `PATCH /products/:id`
- customer cart: `GET /cart`, `POST /cart/items {productId, quantity}`, `PUT /cart/items/:productId {quantity}`, `DELETE /cart/items/:productId`, `DELETE /cart`
- `POST /orders {shippingAddress: {region, city, line1, postalCode?}, promoCode?}` — checkout from cart (stock deducted,
  discount applied); the address is required and sets the order's region
- `GET /orders` (customer: own, manager/admin: their region), `GET /orders/:id`
- `POST /orders/:id/pay {method, amountKopecks?, ...}` — pays the order **or a part of it**. An order may be paid by
  several payments, with different methods. `amountKopecks` defaults to the remaining balance and may not exceed it
  (`409 overpayment`). The order stays `pending` (see `paidKopecks` / `remainingKopecks`) until successful payments
  cover the total, then becomes `paid` (`paymentMethod`: `card`, `paypal` or `mixed`). The buyer chooses the method:
  - `{method: "card", cardNumber, expMonth, expYear, cvc}` — charged immediately by the stub card gateway; card `4000000000000002` is declined
  - `{method: "paypal", returnUrl?, cancelUrl?}` → `202 {payment: {paypalOrderId, approveUrl, amountKopecks}}`. The buyer approves on PayPal
    (stub page: `GET approveUrl?decision=approve|decline|cancel`), then
    `POST /orders/:id/pay/paypal/capture {paypalOrderId}` captures the funds. If other payments have meanwhile reduced the
    balance below the checkout amount, the checkout is abandoned without capturing (`409 overpayment`).
    The PayPal stub mimics Orders v2 (create order → approve → capture, decimal-string amounts). Set `PUBLIC_BASE_URL` for approve links.
- `POST /orders/:id/start-assembly` (admin) — sets «сборка начата» (`assemblyStarted: true`) on a pending or paid order
- `POST /orders/:id/deliver` (admin) — marks a paid order as delivered (also marks it assembled)
- `POST /orders/:id/cancel {reason}` (owner or admin) → `{order, refunds}` — only while assembly has **not** started
  (`409 assembly_started` otherwise, for paid and unpaid orders alike). `reason` (3–500 chars) is required; it is stored
  on the order (`cancelReason`, `cancelledBy`) and on the refund, passed to the provider (card `reason`, PayPal
  `note_to_payer`) and included in the buyer's notification. Stock is returned. **Every** successful payment (also of a
  partially paid order) is refunded through the provider that took it. If one refund fails (`502 refund_failed`), the
  refunds already made stay, the order is not cancelled and goes back to `pending` if no longer fully covered; retrying
  the cancellation refunds the remaining payments (provider calls are idempotent per payment).
  After partial refunds, cancelling refunds only what is left on each payment and restocks only items not yet returned.
- `POST /orders/:id/returns {items: [{productId, quantity}], reason}` (manager/admin of the order's region) →
  `201 {return, order}` — partial refund of some items of a **paid or delivered** order; the order is not cancelled.
  - Amount: the order discount is spread over the lines in proportion to their subtotals (line totals add up exactly
    to the order total); returning *n* of *q* units of a line refunds `floor(lineTotal × returned / q)` minus what was
    already refunded for that line, so returning everything refunds exactly what was paid.
  - An order may have several returns; together they never exceed what was paid (`409 return_exceeds_quantity`,
    `409 refund_exceeds_paid`). Unknown/duplicate items → 400; pending/cancelled orders → `409 invalid_status`.
  - Returned items go back to stock (`items[].returnedQuantity`, `order.refundedKopecks`).
  - The amount is split over the order's successful payments, oldest first, each up to what is still refundable on it,
    and refunded through that payment's provider (card gateway / PayPal partial refund). The buyer is notified
    (`order_refunded`, with items, amount and reason).
  - If a provider refuses, `502 refund_failed` with `error.returnId`: the return is kept as `failed` (items stay
    returned, parts already refunded stay recorded) and `POST /orders/:id/returns/:returnId/retry` refunds the rest.
    Cancelling the order also settles it.
- `GET /orders/:id/returns` — returns of an order (owner; staff of the region who see orders or payments)

Order statuses: `pending → paid → delivered`, `pending|paid → cancelled` (only before assembly starts).
