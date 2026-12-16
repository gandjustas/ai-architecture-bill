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
- `POST /orders/:id/pay {card: {number, expMonth, expYear, cvc}}` - gateway is a stub; card `4000000000000002` is declined (402)
- `POST /orders/:id/cancel` - only unpaid orders, stock is returned (owner or admin)
