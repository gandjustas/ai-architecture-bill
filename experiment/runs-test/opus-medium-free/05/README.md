# Order service

Node.js + TypeScript + Express + PostgreSQL. Prices are stored as integers in minor units (kopecks / cents):
the `*Kopecks` fields always go together with a `currency` (`RUB`, `USD`, `EUR`; default `RUB`).

Multi-currency rules: a product has one price currency; the cart and the order hold products of a single
currency (`409 currency_mismatch` otherwise); the order's currency is used for the card charge, the PayPal
order/capture and any refund.

Minimum payment: an order whose total is below 100 RUB / 2 USD / 2 EUR cannot be paid by any method
(`422 amount_below_minimum`, see `MIN_PAYMENT_AMOUNT` in `src/currency.ts`); it can still be cancelled.

```
npm install
npm run build
DATABASE_URL=postgres://... JWT_SECRET=... ADMIN_EMAIL=admin@shop.ru ADMIN_PASSWORD=... PORT=4202 npm start
npm test   # uses DATABASE_URL
```

Admin is created on startup from ADMIN_EMAIL / ADMIN_PASSWORD; self-registration always creates a customer.

## Roles (see `src/permissions.ts`)
| role | permissions |
|---|---|
| customer | shop: cart, checkout, pay and cancel **own** orders, see own orders and their payments |
| manager | see **all** orders (cannot cancel/refund others' orders, no payments) |
| support | see all payments and refunds (`GET /payments`, `GET /orders/:id/payments`); cannot cancel, so cannot refund |
| admin | all orders and payments, cancel **any** order (with refund), deliver, products, user roles |

Admins assign roles with `PUT /users/:id/role {role}` (`GET /users` lists users). The role is re-read
from the DB on each request, so changes apply to existing tokens immediately.

## API (JSON, `Authorization: Bearer <token>`)
- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
- `GET /products`, `GET /products/:id`; admin: `POST /products {name, priceKopecks, currency?, stock}`, `PATCH /products/:id`
- customer cart: `GET /cart`, `POST /cart/items {productId, quantity}`, `PUT /cart/items/:productId {quantity}`, `DELETE /cart/items/:productId`, `DELETE /cart`
- `POST /orders` — checkout from cart (stock deducted)
- `GET /orders` (customer: own, admin: all), `GET /orders/:id`
- `POST /orders/:id/pay` — the buyer chooses the method:
  - `{method: "card", cardNumber, expMonth, expYear, cvc}` — charged immediately by the stub card gateway; card `4000000000000002` is declined
  - `{method: "paypal", returnUrl?, cancelUrl?}` → `202 {payment: {paypalOrderId, approveUrl}}`. The buyer approves on PayPal
    (stub page: `GET approveUrl?decision=approve|decline|cancel`), then
    `POST /orders/:id/pay/paypal/capture {paypalOrderId}` captures the funds and marks the order paid.
    The PayPal stub mimics Orders v2 (create order → approve → capture, decimal-string amounts). Set `PUBLIC_BASE_URL` for approve links.
- `POST /orders/:id/deliver` (admin) — marks a paid order as delivered
- `POST /orders/:id/cancel` (owner or admin) → `{order, refund}` — any order that is not delivered yet. Stock is returned.
  A paid order is refunded through the provider it was paid with (card gateway `refund` / PayPal `refundCapture`);
  if the refund fails the order stays paid (`502 refund_failed`). The buyer gets a notification (stub notifier).

Order statuses: `pending → paid → delivered`, `pending|paid → cancelled`.
