# Order service

Node.js + TypeScript + Express + PostgreSQL, hexagonal architecture.

- `src/shared` – shared kernel (errors, actor, money in kopecks), transaction/ID/clock ports, pg infrastructure.
- `src/{users,catalog,orders,payments}` – bounded contexts, each with `domain` / `application` (use cases, ports) / `infrastructure` (adapters) / `http` (controllers).
- Contexts talk only via published interfaces: `catalog/application/catalog-api.ts`, `orders/application/order-payment-api.ts`, consumed through adapters.
- `src/composition-root.ts` wires everything.

Env: `DATABASE_URL` (required), `PORT`, `TOKEN_SECRET`, `ADMIN_EMAIL` + `ADMIN_PASSWORD` (bootstrap admin).

API: `POST /auth/register|login`, `GET /auth/me`, `GET/POST /products`, `PATCH /products/:id` (admin),
`GET /cart`, `POST /cart/items`, `PUT|DELETE /cart/items/:productId`, `POST /orders` (checkout, `{deliveryAddress: {region, city, street, postalCode?}, promoCode?}` — the address is mandatory),
`GET /orders`, `GET /orders/:id`, `POST /orders/:id/deliver` (admin; paid → delivered),
`POST /orders/:id/start-assembly` (manager/admin; marks that assembly started),
`POST /orders/:id/cancel {reason}` (reason is mandatory; allowed only while assembly has not started, paid or not; a paid order is refunded via the provider it was paid with — card gateway or PayPal — stock is returned and the customer gets a notification through the stub sender of the `notifications` context, triggered by the `orders.order_cancelled` event), `POST /orders/:id/pay` with `method` chosen by the customer:
  - `card` (default): card fields, charged at once via the stub card gateway (card `4000000000000002` is declined) → 201 / 402;
  - `paypal`: optional `payerEmail`, returns 202 with a pending payment and `approvalUrl` (fake PayPal Orders API in `payments/infrastructure/paypal`, translated by `PayPalAdapter`);
    after approval `POST /payments/:id/capture` → 201 / 402 (payer `declined@paypal.test` is declined).

`npm run build`, `npm test` (uses `DATABASE_URL`).

## Currencies

Products have a `currency` (`RUB` default, `USD`, `EUR`); `priceKopecks` and all other `*Kopecks` amounts are minor units of that currency (kopecks / cents).
A cart and an order hold goods of a single currency only (mixing → 409, both when adding to the cart and at checkout).
The order keeps its currency; card and PayPal payments and refunds are made in the order currency.

## Roles

Policy lives in `src/shared/domain/actor.ts` (`can`, `canInRegion`); roles are assigned by an admin via `PATCH /users/:id/role {role}`,
regions via `PATCH /users/:id/region {region}` (admin only; `ADMIN_REGION` env sets the bootstrap admin's region).

| role | orders | payments | other |
|---|---|---|---|
| customer | own orders only, any region (view, cancel own → refund) | own orders' payments | cart, checkout, pay |
| manager | sees, cancels (with refund), assembles and delivers orders of **own region** | — | |
| support | no foreign orders | sees payments of orders of **own region** (`GET /payments`, `GET /orders/:id/payments`); cannot refund | |
| admin | sees and cancels orders of **own region**, delivery | payments of own region, refunds | catalog, roles, regions |

## Regions

- A user has a region (`null` until an admin assigns it); an order has a delivery region taken from the delivery address given at checkout.
- Regions are normalized (trimmed, upper-cased): `spb` and `SPB` are the same region.
- Staff without a region see no foreign orders or payments; orders of another region are reported as 404.
- A customer's own orders are visible to them regardless of regions.

## Business rules

An order can be paid only if its total is at least 100 RUB / 2 USD / 2 EUR (`MIN_PAYABLE_TOTAL` in `orders/domain/order.ts`); otherwise payment returns 422 `BUSINESS_RULE`.

Cancellation: an order (paid or unpaid) can be cancelled only until assembly starts. The canceller's `reason` is stored on the order, recorded on the refund and included in the customer notification.

## Discounts

Rules in `orders/domain/pricing.ts`, fixed on the order at checkout:
- subtotal > 5000 RUB (100 USD / 100 EUR) → 10%;
- promo code `SALE20` entered at checkout → 20% (unknown codes → 400);
- discounts do not stack, the larger wins; a discount never exceeds 50% of the subtotal; rounded down to whole kopecks/cents.

`totalKopecks` = `subtotalKopecks` − `discountKopecks`; payment, refund and the minimum-payment rule use it.

## Partial payments

`POST /orders/:id/pay` accepts an optional `amountKopecks` (default: the whole outstanding amount), so an order can be paid in several parts, with different methods.
The order tracks `paidKopecks` / `remainingKopecks` and becomes `paid` once successful payments cover its total. A payment above the outstanding amount is rejected (422);
a pending PayPal payment that would overpay at capture time is declined. Cancelling refunds every successful payment through its own provider (`refund.refunds[]`, `refund.method` is `mixed` for several methods).
