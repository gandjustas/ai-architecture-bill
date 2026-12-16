# Order service

Node.js + TypeScript + Express + PostgreSQL, hexagonal architecture.

- `src/shared` – shared kernel (errors, actor, money in kopecks), transaction/ID/clock ports, pg infrastructure.
- `src/{users,catalog,orders,payments}` – bounded contexts, each with `domain` / `application` (use cases, ports) / `infrastructure` (adapters) / `http` (controllers).
- Contexts talk only via published interfaces: `catalog/application/catalog-api.ts`, `orders/application/order-payment-api.ts`, consumed through adapters.
- `src/composition-root.ts` wires everything.

Env: `DATABASE_URL` (required), `PORT`, `TOKEN_SECRET`, `ADMIN_EMAIL` + `ADMIN_PASSWORD` (bootstrap admin).

API: `POST /auth/register|login`, `GET /auth/me`, `GET/POST /products`, `PATCH /products/:id` (admin),
`GET /cart`, `POST /cart/items`, `PUT|DELETE /cart/items/:productId`, `POST /orders` (checkout),
`GET /orders`, `GET /orders/:id`, `POST /orders/:id/cancel`, `POST /orders/:id/pay` (stub gateway; card `4000000000000002` is declined).

`npm run build`, `npm test` (uses `DATABASE_URL`).
