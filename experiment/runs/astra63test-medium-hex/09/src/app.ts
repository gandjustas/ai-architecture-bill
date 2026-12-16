import type { Pool } from "pg";
import { PgUsers } from "./users/infrastructure/postgres.js";
import { NodeCredentials } from "./users/infrastructure/crypto.js";
import { Users } from "./users/service.js";
import { PgProducts } from "./catalog/infrastructure/postgres.js";
import { Catalog } from "./catalog/service.js";
import { Orders } from "./orders/service.js";
import type { Notifications } from "./orders/ports.js";
import { StubNotifications } from "./orders/infrastructure/notifications.js";
import { PgWork } from "./infrastructure/database.js";
import { PaymentService } from "./payments/service.js";
import { StubCardGateway } from "./payments/infrastructure/stub.js";
import {
  PayPalAdapter,
  StubPayPalApi,
} from "./payments/infrastructure/paypal.js";
import { routes } from "./http.js";
export function userService(db: Pool) {
  return new Users(new PgUsers(db), new NodeCredentials());
}
export function app(
  db: Pool,
  notifications: Notifications = new StubNotifications(),
) {
  return routes(
    userService(db),
    new Catalog(new PgProducts(db)),
    new Orders(
      new PgWork(db),
      new PaymentService({
        card: new StubCardGateway(),
        paypal: new PayPalAdapter(new StubPayPalApi()),
      }),
      notifications,
    ),
  );
}
