# Order service

Node.js + TypeScript + Express + PostgreSQL. Prices are stored in kopecks (integers).

```
npm install
npm run build
DATABASE_URL=postgres://... JWT_SECRET=... ADMIN_EMAIL=admin@shop.ru ADMIN_PASSWORD=... PORT=4202 npm start
npm test   # uses DATABASE_URL
```

Admin is created on startup from ADMIN_EMAIL / ADMIN_PASSWORD; self-registration always creates a customer.

## API (JSON, `Authorization: Bearer <token>`)
- `POST /auth/register`, `POST /auth/login`, `GET /auth/me`
- `GET /products`, `GET /products/:id`; admin: `POST /products`, `PATCH /products/:id`
- customer cart: `GET /cart`, `POST /cart/items {productId, quantity}`, `PUT /cart/items/:productId {quantity}`, `DELETE /cart/items/:productId`, `DELETE /cart`
- `POST /orders` — checkout from cart (stock deducted)
- `GET /orders` (customer: own, admin: all), `GET /orders/:id`
- `POST /orders/:id/pay {cardNumber, expMonth, expYear, cvc}` — stub gateway; card `4000000000000002` is declined
- `POST /orders/:id/cancel` — only pending orders, stock returned
