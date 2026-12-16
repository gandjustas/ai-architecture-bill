import { Pool } from 'pg';
import { Users } from './users/application';
import { PgUsers, credentials } from './users/infrastructure';
import { Products } from './catalog/application';
import { PgProducts } from './catalog/infrastructure';
import { Shopping } from './orders/application';
import { PgCarts, PgOrders, notificationStub } from './orders/infrastructure';
import { PaymentService, ViewPayments } from './payments/application';
import { PgPayments, PgPaymentHistory, cardAdapter } from './payments/infrastructure';
import { paypalAdapter } from './payments/paypal';
import { PgTransaction } from './transaction';
import { createApp } from './http';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const accounts = new Users(new PgUsers(pool), credentials);
const catalog = new Products(new PgProducts(pool));
const transactions = new PgTransaction(pool, client => ({
  carts: new PgCarts(client),
  orders: new PgOrders(client),
  inventory: new Products(new PgProducts(client)),
  payments: new PaymentService(new PgPayments(client), { card: cardAdapter, paypal: paypalAdapter })
}));

const port = Number(process.env.PORT ?? 3000);
const history = new ViewPayments(new PgPaymentHistory(pool));
createApp(accounts, catalog, new Shopping(transactions, notificationStub), history)
  .listen(port, () => console.log('HTTP server listening on port', port));
