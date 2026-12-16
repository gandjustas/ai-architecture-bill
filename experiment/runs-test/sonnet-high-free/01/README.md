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
- `POST /orders/:id/pay` - the buyer picks the method: `{method: "card", card: {number, expMonth, expYear, cvc}}` (a missing method means card) or `{method: "paypal", paypal: {email}}`. Both providers are stubs (card `4000000000000002` and payer `declined@paypal.test` are declined with 402). PayPal flow: create order, then capture; amounts are sent as decimal strings in RUB.
- `POST /orders/:id/cancel` - only unpaid orders, stock is returned (owner or admin)
