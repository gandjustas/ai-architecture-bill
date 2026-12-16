import { Pool } from 'pg';
import { appFor } from './http/app';
import { Users } from './users/application';
import { PgUsers } from './users/infrastructure/postgres';
import { NodeSecrets } from './users/infrastructure/secrets';
import { Catalog } from './catalog/application';
import { PgProducts } from './catalog/infrastructure/postgres';
import { Orders } from './orders/application';
import { PgOrders } from './orders/infrastructure/postgres';
import { MockMailbox } from './orders/infrastructure/mock-mailbox';
import { Payments } from './payments/application';
import { MockCardGateway, PgPayments, PgPaymentReader } from './payments/infrastructure/adapters';
import { ListPayments } from './payments/list-payments';
import { MockPayPalApi, PayPalGateway } from './payments/infrastructure/paypal';
import { PgTransactions } from './infrastructure/transactions';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const gateways = { card: new MockCardGateway(), paypal: new PayPalGateway(new MockPayPalApi()) };
const transactions = new PgTransactions(pool, client => ({
  repo: new PgOrders(client),
  notifications: new MockMailbox(client),
  inventory: new Catalog(new PgProducts(client)),
  payments: new Payments(gateways, new PgPayments(client))
}));
const users = new Users(new PgUsers(pool), new NodeSecrets());
const catalog = new Catalog(new PgProducts(pool));
const listPayments = new ListPayments(new PgPaymentReader(pool));
const server = appFor(users, catalog, new Orders(transactions), listPayments).listen(Number(process.env.PORT ?? 3000));
function shutdown() {
  server.close(() => { void pool.end(); });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
