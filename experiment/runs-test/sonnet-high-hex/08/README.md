# Shop orders service

Order management for an online shop. Node.js + TypeScript + Express + PostgreSQL, hexagonal architecture.
All amounts are integers in minor units (kopecks for RUB, cents for USD/EUR); field names keep the `Kopecks` suffix.

## Run

```
DATABASE_URL=postgres://... npm run dev          # or: npm run build && npm start
npm test                                         # needs DATABASE_URL (tests truncate the tables!)
```

Environment: `DATABASE_URL` (required), `PORT` (default 3000), `TOKEN_SECRET` (required when `NODE_ENV=production`),
`ADMIN_EMAIL` + `ADMIN_PASSWORD` (optionally provision an administrator at startup). The schema is created at startup.

## API

| Method & path | Who | Notes |
|---|---|---|
| `POST /auth/register` `{email,password}` | anyone | always creates a customer |
| `POST /auth/login` `{email,password}` | anyone | returns `{token,user}`; send `Authorization: Bearer <token>` |
| `GET /products`, `GET /products/:id` | anyone | `priceKopecks`, `stock` |
| `POST /products`, `PATCH /products/:id` | admin | `{name,description?,priceKopecks,currency?,stock}`; `currency` is RUB (default), USD or EUR |
| `GET /cart`, `POST /cart/items {productId,quantity}`, `PUT /cart/items/:productId {quantity}`, `DELETE /cart/items/:productId`, `DELETE /cart` | customer | |
| `POST /orders` | customer | checkout: creates a pending order, writes off stock, empties the cart; optional body `{"promoCode": "SALE20"}` (unknown code: 400 `invalid_promo_code`); the order shows `subtotalKopecks`, `discountKopecks`, `discountPercent`, `promoCode` and `totalKopecks` (the amount to pay) |
| `GET /orders`, `GET /orders/:id` | customer (own) / admin (all) | |
| `POST /orders/:id/pay` | customer (owner) | `{"method":"card","card":{number,expMonth,expYear,cvc}}` (`method` optional for cards) or `{"method":"paypal","paypal":{"email"}}`; optional `"amountKopecks"` pays only that part of the order (default: all that is left); 200 with the order (`paidKopecks`, `remainingKopecks`, `paymentAmountKopecks`), 402 declined (the part is not counted), 409 `overpayment` if the amount exceeds what is left, 400 `invalid_amount` |
| `POST /orders/:id/cancel` | owner / admin | body `{"reason": "..."}` (required, up to 500 chars, else 400 `invalid_reason`); allowed for pending or paid orders **only while assembly has not started** (409 `order_assembly_started` otherwise, paid or not) and not after delivery; every successful payment of the order is refunded through the provider that took it, the reason goes to each refund (502 `refund_failed` if the provider refuses, the order stays paid); stock is returned; the customer is notified, with the reason |
| `POST /orders/:id/start-assembly` | admin | marks assembly as started (`assemblyStarted`, `assemblyStartedAt` in the order); pending or paid orders, once (409 `order_assembly_already_started`); from then on the order cannot be cancelled |
| `POST /orders/:id/deliver` | admin | paid -> delivered; a delivered order can no longer be cancelled |

Gateway stubs: every valid card is approved except `4000000000000002` and `4000000000009995`; PayPal (two-step create order + capture) approves every payer except e-mails starting with `declined`.
`payments` picks a strategy per method (`payments/application/payment-methods.ts`); a new method = new strategy + gateway port.

## Payment in parts

An order can be paid with several payments, also by different methods (card, PayPal): `POST /orders/:id/pay` with an `amountKopecks` for each part. The order tracks `paidKopecks` (the sum of successful payments) and `remainingKopecks`; it stays `pending` until the payments cover its total and then becomes `paid`. A declined payment is recorded but does not count. Overpayment is forbidden (409 `overpayment`, nothing is charged), and without an amount all that is left is paid, so a single full payment works as before. The minimum payment rule is about the order total, not about each part.

Cancelling returns **all** successful payments, each through its own provider and in the order currency (one refund per payment, `refundIds` in the order); this includes an order that is only partly paid. If a provider refuses some refund, the order stays as it was (502 `refund_failed`), the refunds that went through stay recorded, and cancelling again retries only the rest. The customer's notification lists every returned payment.

## Roles

| Role | May |
|---|---|
| customer | shop (cart, checkout), pay, see and cancel **own** orders only |
| manager | see **all** orders (read-only) |
| support | see payments and their refunds (`GET /payments`, `GET /payments/:id`, `?orderId=`); cannot cancel orders, so cannot cause refunds |
| admin | manage the catalog and users (`POST /users {email,password,role}`), mark orders delivered, **cancel any order** (refunding if paid), see orders and payments |

Public registration always creates customers; the first admin comes from `ADMIN_EMAIL`/`ADMIN_PASSWORD`. Refunds exist only as a part of cancelling an order.

## Currencies

Every product price has a currency. A cart (and so an order) holds one currency only: adding a product in another currency
returns 409 `currency_mismatch`, and checkout refuses a cart that became mixed after a currency change. An order carries its
currency; the payment and the refund happen in it (the refund always uses the currency of the original payment).

## Assembly and cancellation reason

An order has an *assembly started* flag, set by an admin with `POST /orders/:id/start-assembly`. Once it is set the order can no longer be cancelled, paid or unpaid (an unpaid order can still be paid). `cancel` requires a `reason` from whoever cancels; it is stored on the order (`cancellationReason`), recorded with the refund (`refunds.reason`, shown to support in the payment view), passed to the card processor / PayPal, and included in the customer's notification. The rules live in `Order.startAssembly` / `Order.assertCancellable` / `Order.cancel` and `orders/domain/cancellation-reason.ts`.

## Discounts

The order total is the sum of price x quantity (`subtotalKopecks`) minus a discount, fixed at checkout: 10% when the subtotal is above 5000 roubles (100 USD / 100 EUR; exactly the threshold gets nothing), or 20% when the promo code `SALE20` is entered (any amount, case-insensitive). Discounts do not add up, the larger one applies, and a discount never exceeds 50% of the subtotal; it is rounded down to a whole minor unit. `totalKopecks` is the discounted amount, and payment, refund and the minimum payment rule all work with it. The cart still shows the sum before discount. The rules live in `orders/domain/discount-rules.ts`.

## Minimum payment

An order whose total is below 100 RUB (2 USD, 2 EUR) cannot be paid: 409 `order_below_minimum`, nothing is charged or recorded.
Such an order can still be cancelled. It is checked against the total after the discount. The rule lives in `orders/domain/payment-rules.ts` and `Order.assertPayable`.

## Architecture

```
src/
  shared/kernel/        errors, Principal, ports (Clock, IdGenerator, TransactionManager) - no dependencies
  <context>/            users | catalog | orders | payments | notifications
    domain/             entities and rules, no framework/DB imports
    application/        use cases + outbound ports (repositories, gateways)
    infrastructure/     adapters: pg-* repositories, HTTP routers (infrastructure/http), gateway adapters
    index.ts            public API of the context (catalog, payments) - the only thing others may import
  infrastructure/       PostgreSQL wiring (pool, transactions, schema), HTTP support
  composition-root.ts   wires concrete adapters to use cases
```

* `orders` talks to `catalog` and `payments` only through its own ports (`CatalogGateway`, `PaymentGateway`);
  anti-corruption adapters in `orders/infrastructure` call the public APIs (`CatalogApi`, `PaymentsApi`).
* Contexts also talk through events: `orders` publishes `OrderCancelled` after commit (in-memory bus); `notifications` subscribes and
  looks the recipient up through the users public API. Notification sending is a stub (log).
* Tables of different contexts have no foreign keys between them.
* Checkout and cancellation run in one DB transaction (stock rows are locked in id order; the order row is locked
  with `FOR UPDATE`), so stock never goes negative and pay/cancel races are serialized.
* `tests/architecture.test.ts` enforces the dependency rules.
