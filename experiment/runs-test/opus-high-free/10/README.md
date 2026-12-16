# Order service

Order management for an online shop: Node.js, TypeScript, Express, PostgreSQL. Prices are stored as integers in minor units (kopecks, cents) together with a currency: RUB, USD or EUR.

## Running

```
npm install
npm run build
DATABASE_URL=postgres://... JWT_SECRET=... npm start
```

Environment: `DATABASE_URL` (required), `JWT_SECRET` (required), `PORT` (default 4205),
`JWT_EXPIRES_IN` (default `12h`), `ADMIN_EMAIL` + `ADMIN_PASSWORD` (bootstrap administrator),
`ADMIN_REGION` (its region, e.g. `RU-MOW`; without one the admin handles no orders until given a region).
A local `.env` file is read as a fallback; real environment variables take precedence.
The schema is created on startup (`npm run migrate` does it separately).

Tests: `npm test` (uses `DATABASE_URL`; **drops and recreates the `public` schema** of that database).

## API

All bodies are JSON. Authenticated routes need `Authorization: Bearer <token>`.

| Method | Path | Who | Description |
|---|---|---|---|
| POST | /auth/register | anyone | `{email, password, region?}` → customer account + token |
| POST | /auth/login | anyone | `{email, password}` → token |
| GET | /auth/me | user | current user (with `region`) and permissions |
| GET | /regions | anyone | region reference list `{code, name}` (ISO 3166-2 codes) |
| GET | /users | admin | list users |
| PATCH | /users/:id/role | admin | `{role: "customer" \| "manager" \| "support" \| "admin"}` |
| PATCH | /users/:id/region | admin | `{region: "RU-SPE"}` or `{region: null}` |
| GET | /products | anyone | `?limit&offset&inStock=true&currency=USD` |
| GET | /products/:id | anyone | product |
| POST | /products | admin | `{name, description?, priceMinor, currency?, stock}` (currency defaults to RUB) |
| PATCH | /products/:id | admin | partial update |
| GET | /cart | user | cart with totals and a `pricing` preview; `?promoCode=SALE20` to preview a code |
| PUT | /cart/items/:productId | user | `{quantity}` set quantity |
| DELETE | /cart/items/:productId | user | remove line |
| DELETE | /cart | user | clear cart |
| POST | /orders | user | `{deliveryAddress: {region, city, street, house, apartment?, postalCode?}, promoCode?}`: place order from cart (stock is reserved, discount applied); the address region becomes the order's `deliveryRegion` |
| GET | /orders | user | own orders; manager and admin also see orders of their region; `?status=&currency=` |
| GET | /orders/:id | owner; manager, admin of its region | order with items; payments and refunds only for owner/admin |
| GET | /orders/:id/payments | owner; support, admin of its region | payments and refunds of the order |
| POST | /orders/:id/pay | owner | one payment, full or partial: card `{method: "card", card: {number, expMonth, expYear, cvc}, amountMinor?}`; PayPal `{method: "paypal", amountMinor?, returnUrl?, cancelUrl?}`; no `amountMinor` = the rest |
| POST | /orders/:id/paypal/capture | owner | complete a PayPal payment the buyer approved |
| POST | /orders/:id/cancel | owner; manager, admin of its region | `{reason}` (required): cancel a pending or paid order before assembly starts; stock is returned, every successful payment is refunded; answers `{order, refunds}` |
| POST | /orders/:id/item-refunds | manager, admin of its region | `{items: [{productId, quantity}], reason}`: refund some items of a paid or delivered order without cancelling it → 201 `{order, itemRefund}` |
| POST | /orders/:id/item-refunds/:refundId/retry | manager, admin of its region | send the money a `partial` item refund is still waiting for |
| POST | /orders/:id/assembly/start | admin of its region | mark that warehouse assembly has started |
| POST | /orders/:id/deliver | admin of its region | mark a paid order as delivered |
| GET | /payments | support, admin | payments of the orders of the user's region, with customer, order status, region and refunds; `?orderId=&status=&method=` |
| GET | /notifications | user | notifications sent to the current user |

Order statuses: `pending` → `paid` → `delivered`; `pending` or `paid` → `cancelled`.
Assembly is a separate mark (`assemblyStartedAt`), not a status: it can be set on a pending or a paid
order. Once assembly has started, the order cannot be cancelled (`assembly_started`), paid or not.
A delivered order cannot be cancelled (`order_delivered`); delivery also sets the assembly mark.

Errors: `{error: {code, message, details?}}`. Notable codes: `insufficient_stock` (409),
`order_already_paid` / `order_cancelled` (409), `payment_declined` (402), `email_taken` (409),
`payment_not_approved` / `no_pending_paypal_payment` (409), `payment_provider_error` (502),
`amount_below_minimum` / `invalid_promo_code` (422), `assembly_started` / `assembly_already_started` (409), `refund_failed` / `order_delivered` / `order_not_paid` / `order_already_delivered` (409),
`overpayment` / `cancellation_in_progress` (409), `unknown_region` (422),
`item_not_in_order` (422), `refund_quantity_exceeded` / `item_refund_incomplete` / `item_refund_not_partial` / `refund_exceeds_paid` (409).

## Order total and discounts

`subtotalMinor` = Σ price × quantity; `totalMinor` = subtotal − `discountMinor`. The total after
discount is what is paid and refunded and what the minimum-payment rule checks.
Rules (`src/services/pricing.ts`):

- subtotal **more than** 5000 RUB (100 USD / 100 EUR — fixed equivalents, same 1:50 ratio as the
  minimum-payment rule): 10%;
- promo code `SALE20`, entered by the customer at checkout (`POST /orders {"promoCode": "SALE20"}`,
  case-insensitive): 20%. An unknown code fails checkout with 422 `invalid_promo_code`;
- discounts do not stack: the larger applies (`discount: {type, percent, promoCode}` on the order);
- a discount never exceeds 50% of the subtotal (also enforced by a database check);
- the discount is rounded down to a whole kopeck/cent.

The discount is fixed when the order is placed; later price or rule changes do not affect it.

## Minimum payment

An order can be paid only if its total is at least **100 RUB, 2 USD or 2 EUR** (fixed thresholds per
currency, `src/services/payment-policy.ts`). Below that, every payment step (card, PayPal checkout,
PayPal capture) answers 422 `amount_below_minimum` with `{totalMinor, minimumMinor, currency}`, and
nothing is charged or recorded. Such an order can still be placed and cancelled.

## Partial payments

An order can be paid in parts, with several payments and different methods (card and PayPal mixed).
Every `POST /orders/:id/pay` takes an optional `amountMinor` (a positive integer in the order
currency); without it the payment is for everything still to be paid.

- The order has `paidMinor` (sum of successful payments), `remainingMinor` and `refundedMinor`.
- It stays `pending` while `paidMinor < totalMinor` and becomes `paid` (with `paidAt`) when the
  successful payments reach the total. Declined, pending and voided payments do not count.
- **No overpayment**: a payment above `remainingMinor` is refused with 409 `overpayment`
  (`{amountMinor, totalMinor, paidMinor, remainingMinor, currency}`) before anything is charged.
  The database enforces it as well (`orders_no_overpayment_check`: `paid_minor <= total_minor`;
  `orders_paid_in_full_check`: a `paid`/`delivered` order has `paid_minor = total_minor`).
- An order has at most one PayPal checkout waiting for approval. Asking again without an amount or
  with the same amount returns it; a different amount replaces it (the old one is voided). When a
  payment shrinks the remainder below an open checkout's amount, that checkout is voided at once, and a
  capture is also re-checked under the order lock, so PayPal can never take more than is left.
- The minimum-payment rule applies to the order total, not to each part.

## Payment methods

The buyer chooses the method in `POST /orders/:id/pay`. A body with only `card` (the original API)
still means a card payment.

- **Card**: one step. The gateway answers at once; the payment succeeds (the order becomes `paid` if
  this covers the rest) or is `declined`.
- **PayPal**: two steps, following the PayPal Orders API. `pay` creates a PayPal checkout and returns
  `action.url` where the buyer approves the payment; the order stays `pending` and the payment is
  `pending`. Asking again returns the same checkout. After approval the client calls
  `POST /orders/:id/paypal/capture`. Capturing before approval gives `payment_not_approved`.

Paying the order in full by card or cancelling it voids an unfinished PayPal checkout (payment status
`voided`), so it can no longer be captured. Amounts go to PayPal as decimals in the order currency (`"39.98"` RUB, `"25.00"` USD); the captured
amount is checked against the payment amount. Capture retries are idempotent (request key per PayPal order).

Code layout: `src/payment/gateway.ts` (card API + stub), `src/payment/paypal.ts` (PayPal API + stub),
`src/payment/providers.ts` (adapters that turn both APIs into the shop's own outcomes),
`src/services/payments.ts` (payment flows on top of orders).

### PayPal stub

`StubPayPalClient` keeps checkouts in memory. The approve link points to
`GET /paypal-sandbox/checkoutnow?token=...&payer=...`, which plays the buyer approving on PayPal.
Payer `declined@paypal.test` makes the capture fail with `instrument_declined`.
Set `PUBLIC_URL` if the service is not reachable at `http://localhost:PORT`.

## Card gateway stub

`StubPaymentGateway` approves any valid card except the test numbers
`4000000000000002` (card_declined) and `4000000000009995` (insufficient_funds).
Card numbers are checked with Luhn and expiry before charging; only the last 4 digits are stored.
A declined attempt is recorded and the order stays `pending`, so it can be retried.

## Roles, permissions and regions

Access is checked by permission, never by role name; `src/permissions.ts` holds the only
role → permission table. `GET /auth/me` returns the current user's permissions.

Regions are a reference table (`regions`, ISO 3166-2 codes: `RU-MOW`, `RU-SPE`, …; `GET /regions`).
A user has a region (`region`, may be null); an order has a delivery address and its region
(`deliveryAddress`, `deliveryRegion`), entered by the customer at checkout and fixed afterwards.
Order permissions apply **only to orders delivered to the user's own region**; a staff member
without a region handles no one else's orders. Products and users are managed across regions.

| Permission | customer | manager | support | admin |
|---|---|---|---|---|
| `orders:read:region` — see orders of own region |  | ✓ |  | ✓ |
| `orders:cancel:region` — cancel orders of own region |  | ✓ |  | ✓ |
| `refunds:create` — refund someone else's order when cancelling it, refund items (own region) |  | ✓ |  | ✓ |
| `payments:read:region` — see payments and refunds of orders of own region |  |  | ✓ | ✓ |
| `orders:assemble`, `orders:deliver` (own region) |  |  |  | ✓ |
| `products:manage`, `users:manage` (all regions) |  |  |  | ✓ |

- Every user, staff included, can shop: cart, own orders, paying and cancelling own orders
  (with a refund if paid: refunding yourself is a customer right, not a staff one), wherever
  the order is delivered.
- A customer sees only their own orders, whatever their region.
- A manager sees the orders of their region (items, status, totals, not payments) and can cancel
  them, with a refund if paid. An admin does the same and also sees their payments, starts assembly
  and marks delivery, all within their region.
- Support sees payments and refunds of the orders of their region (`GET /payments`,
  `GET /orders/:id/payments`), not the orders themselves, and cannot cancel or refund.
- An order the user may not see (another region included) is reported as 404; staff who can see it
  but lack the right to act get 403.
- Roles and regions are assigned by an admin (`PATCH /users/:id/role`, `PATCH /users/:id/region`);
  changes apply to existing tokens at once because the user is re-read on every request. A customer
  may give a region at registration; an unknown region gives 422 `unknown_region`.
- Orders placed before regions existed have no delivery region (`legacy_without_address` is set
  for them, so they can still be paid, cancelled and delivered) and are visible only to their
  customers until `orders.delivery_region` / `delivery_address` are filled in. The database
  requires both, with matching region, for every other order (`orders_delivery_address_check`).

## Currencies

- Every product price has a currency (`RUB`, `USD`, `EUR`). All amounts in the API are integers in
  minor units (`priceMinor`, `totalMinor`, `amountMinor`) next to a `currency` field.
- A cart holds products of one currency: adding a product in another currency gives 409
  `currency_mismatch`. Checkout checks again (an admin may have changed a product's currency
  meanwhile) and refuses to create a mixed order.
- The order takes the currency of its products. Payments (card and PayPal) and refunds are made in the
  order currency; `payments.currency` and `refunds.currency` are tied to the order's currency by a
  composite foreign key, so the database rejects anything else.
- There is no currency conversion anywhere. Existing data was migrated as RUB.

## Cancellation and refunds

`POST /orders/:id/cancel` with `{"reason": "..."}` (customer for own orders, or admin). The reason is
required (1–500 characters). It is stored on the order (`cancellationReason`, with `cancelledBy`) and on
every refund (`reason`), sent to the payment provider (card gateway refund reason, PayPal
`note_to_payer`) and included in the customer notification.

- **assembly started** (`POST /orders/:id/assembly/start` was called): refused with 409
  `assembly_started`, whether the order is paid or not.

- **pending** or **paid**: what is left of every successful payment (an order may be paid in parts,
  by card and by PayPal, and items may already have been refunded) is refunded through the provider
  that took it, then the items not refunded before go back to stock, an unfinished PayPal checkout is
  voided and the order becomes `cancelled`. The response is `{order, refunds}` (the refunds made by
  cancelling; empty if nothing was left to refund); all attempts are in `GET /orders/:id` → `refunds`.
  Refused (409 `item_refund_incomplete`) while an item refund is still `partial`.
  If a provider refuses, the answer is 409 `refund_failed` (`details.refunds` lists this attempt's
  refunds) and the failed attempt is recorded:
  - if no money went back, nothing else changes (`cancellationInProgress: false`);
  - if some payments were refunded, the cancellation stays in progress
    (`cancellationRequestedAt` is set, `cancellationInProgress: true`): the order cannot be paid,
    assembled or delivered (409 `cancellation_in_progress`) until cancelling again refunds the
    remaining payments; the first reason is kept. If the provider is unreachable, the answer is 502 and
  nothing changes. Retrying is safe: the refund idempotency key is derived from the provider's
  transaction id, how much of that payment was already refunded and the amount, so the customer is
  never paid twice.
- **delivered** or **cancelled**: refused with 409.

Test stubs: card `4000000000005126` charges fine but refunds are refused; PayPal payer
`norefund@paypal.test` gives `REFUND_NOT_ALLOWED`. Both stubs accept several partial refunds per
payment, up to the amount taken.

## Refunding part of the items

A manager or an admin of the order's region (`refunds:create`) can give back money for some items
of a **paid or delivered** order without cancelling it:
`POST /orders/:id/item-refunds` with `{"items": [{"productId": 1, "quantity": 2}], "reason": "..."}`.

- **Amount**: the returned items' share of the order total after its discount. The total is spread
  over the units in proportion to their price: with G the list-price value of all units refunded so
  far, the value refunded so far is `floor(G × totalMinor / subtotalMinor)`, and each item refund
  takes its increase. Item refunds therefore never add up to more than the total, and refunding
  every item gives back exactly the total (e.g. SALE20 on 3 × 333.33 + 100.01: 266.66, 266.66,
  266.67, 80.01 = 880.00).
- **Several refunds per order**: each item can be refunded up to the units still in the order
  (`items[].refundedQuantity`, 409 `refund_quantity_exceeded` above that). All refunds of an order,
  cancellation included, never exceed what was paid (`refundedMinor ≤ paidMinor`, also a database
  check, as are `payments.refunded_minor ≤ amount_minor` and `refunded_quantity ≤ quantity`).
- **Stock**: the refunded units go back to stock. Cancelling later returns only the units left.
- **Several payments**: the amount is spread over the order's payments, oldest first, each up to
  what is left of it (payment `refundedMinor`); each part goes through the provider that took that
  payment. If a provider refuses a part, it is taken from the next payment with money left.
- **Result**: 201 `{order, itemRefund}`. `itemRefund` has `lines` (product, quantity, amount),
  `amountMinor`, `status`, `reason`, `createdBy` and `refunds` (the payment parts, each linked
  by `itemRefundId`). The order shows `itemRefunds` to everyone who sees it, with the payment parts
  only for those who see payments. The customer gets an `order_items_refunded` notification listing
  the items, the reason and where the money went.
- **Failures**: if no money went back, nothing changes and the answer is 409 `refund_failed` with
  `itemRefund.status = "failed"` (kept for the record). If only part went back, the items count as
  returned, the item refund is `partial` with `outstandingMinor`, the answer is 409 `refund_failed`,
  and the order takes no new item refund and cannot be cancelled (`item_refund_incomplete`) until
  `POST /orders/:id/item-refunds/:refundId/retry` sends the rest.
- Not for pending (even partly paid) orders (`order_not_paid`) or cancelled ones (`order_cancelled`).

## Notifications

On cancellation, item refunds and delivery the customer gets a notification. It is written to the
`notifications` table in the same transaction as the change (transactional outbox) and sent right
after commit through the `Notifier` interface. The stub (`StubNotifier`) logs the message. If
sending fails, the business operation still succeeds; the message stays `pending` and is retried
on startup and every 30 s, up to 5 attempts.

## Consistency

- Checkout locks the user's cart lines and the product rows (in id order) in one transaction,
  so concurrent checkouts never oversell and one cart cannot become two orders.
- Pay and cancel lock the order row, so parallel payments cannot together overpay the order and an
  order cannot be paid and cancelled at once; `paid_minor` is updated in the same transaction as the
  payment, and check constraints refuse an overpaid or underpaid `paid` order.
- Item refunds lock the order row and its item rows, so parallel refunds cannot return the same
  units twice; refund totals on payments and orders are updated in the same transaction as each
  successful refund.
