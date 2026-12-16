# Order service

Order management for an online shop: Node.js, TypeScript, Express, PostgreSQL. Prices are stored in kopecks (integer).

## Running

```
npm install
npm run build
DATABASE_URL=postgres://... JWT_SECRET=... npm start
```

Environment: `DATABASE_URL` (required), `JWT_SECRET` (required), `PORT` (default 4205),
`JWT_EXPIRES_IN` (default `12h`), `ADMIN_EMAIL` + `ADMIN_PASSWORD` (bootstrap administrator).
A local `.env` file is read as a fallback; real environment variables take precedence.
The schema is created on startup (`npm run migrate` does it separately).

Tests: `npm test` (uses `DATABASE_URL`; **drops and recreates the `public` schema** of that database).

## API

All bodies are JSON. Authenticated routes need `Authorization: Bearer <token>`.

| Method | Path | Who | Description |
|---|---|---|---|
| POST | /auth/register | anyone | `{email, password}` → customer account + token |
| POST | /auth/login | anyone | `{email, password}` → token |
| GET | /auth/me | user | current user |
| GET | /users | admin | list users |
| PATCH | /users/:id/role | admin | `{role: "customer" \| "admin"}` |
| GET | /products | anyone | `?limit&offset&inStock=true` |
| GET | /products/:id | anyone | product |
| POST | /products | admin | `{name, description?, priceKopecks, stock}` |
| PATCH | /products/:id | admin | partial update |
| GET | /cart | user | cart with totals |
| PUT | /cart/items/:productId | user | `{quantity}` set quantity |
| DELETE | /cart/items/:productId | user | remove line |
| DELETE | /cart | user | clear cart |
| POST | /orders | user | place order from cart (stock is reserved) |
| GET | /orders | user | own orders; admin sees all; `?status=` |
| GET | /orders/:id | owner/admin | order with items and payment attempts |
| POST | /orders/:id/pay | owner | `{card: {number, expMonth, expYear, cvc}}` |
| POST | /orders/:id/cancel | owner/admin | cancel unpaid order, return stock |

Order statuses: `pending` → `paid` or `pending` → `cancelled`.

Errors: `{error: {code, message, details?}}`. Notable codes: `insufficient_stock` (409),
`order_already_paid` / `order_cancelled` (409), `payment_declined` (402), `email_taken` (409).

## Payment gateway stub

`StubPaymentGateway` approves any valid card except the test numbers
`4000000000000002` (card_declined) and `4000000000009995` (insufficient_funds).
Card numbers are checked with Luhn and expiry before charging; only the last 4 digits are stored.
A declined attempt is recorded and the order stays `pending`, so it can be retried.

## Consistency

- Checkout locks the user's cart lines and the product rows (in id order) in one transaction,
  so concurrent checkouts never oversell and one cart cannot become two orders.
- Pay and cancel lock the order row, so an order cannot be paid twice, or paid and cancelled at once;
  a unique partial index also allows only one successful payment per order.
