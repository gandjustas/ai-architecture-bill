import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { PostgresCatalog } from './catalog/infrastructure/postgres-catalog';
import { Catalog, Inventory } from './catalog/use-cases';
import { createApp } from './http/app';
import { PostgresOrderUnitOfWork } from './infrastructure/order-unit-of-work';
import { PostgresOrders } from './orders/infrastructure/postgres-orders';
import { Orders } from './orders/use-cases';
import { PayPalAdapter } from './payments/infrastructure/paypal-adapter';
import { PostgresPayments } from './payments/infrastructure/postgres-payments';
import { StubCardGateway } from './payments/infrastructure/stub-gateway';
import { StubPayPalApi } from './payments/infrastructure/stub-paypal-api';
import { PaymentHistory } from './payments/payment-history';
import { NodeCredentials } from './users/infrastructure/node-credentials';
import { PostgresUsers } from './users/infrastructure/postgres-users';
import { Users } from './users/use-cases';

const now = () => new Date();

export function composeUsers(pool: Pool): Users {
  return new Users(new PostgresUsers(pool), new NodeCredentials(), randomUUID, now);
}

export function composeApp(pool: Pool) {
  const catalog = new PostgresCatalog(pool);
  const orders = new Orders(
    new PostgresOrders(pool),
    new Inventory(catalog),
    new PostgresOrderUnitOfWork(pool, new StubCardGateway(), new PayPalAdapter(new StubPayPalApi())),
    randomUUID,
    now,
  );
  return createApp({
    users: composeUsers(pool),
    catalog: new Catalog(catalog, randomUUID),
    paymentHistory: new PaymentHistory(new PostgresPayments(pool), orders),
    orders,
  });
}
