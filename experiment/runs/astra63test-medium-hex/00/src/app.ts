import type { Pool } from "pg";
import { PgUsers } from "./users/infrastructure/postgres.js";
import { NodeCredentials } from "./users/infrastructure/crypto.js";
import { Users } from "./users/service.js";
import { PgProducts } from "./catalog/infrastructure/postgres.js";
import { Catalog } from "./catalog/service.js";
import { Orders } from "./orders/service.js";
import { PgWork } from "./infrastructure/database.js";
import { CardPayments } from "./payments/service.js";
import { StubGateway } from "./payments/infrastructure/stub.js";
import { routes } from "./http.js";
export function userService(db: Pool) {
  return new Users(new PgUsers(db), new NodeCredentials());
}
export function app(db: Pool) {
  return routes(
    userService(db),
    new Catalog(new PgProducts(db)),
    new Orders(new PgWork(db), new CardPayments(new StubGateway())),
  );
}
