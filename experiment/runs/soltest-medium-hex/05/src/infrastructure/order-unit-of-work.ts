import type { Pool } from 'pg';
import { PostgresCatalog } from '../catalog/infrastructure/postgres-catalog';
import { Inventory } from '../catalog/use-cases';
import { PostgresNotificationStub } from '../orders/infrastructure/postgres-notification-stub';
import { PostgresOrders } from '../orders/infrastructure/postgres-orders';
import type { OrderTransaction, OrderUnitOfWork } from '../orders/ports';
import { PostgresPayments } from '../payments/infrastructure/postgres-payments';
import type { CardGateway, PayPalGateway } from '../payments/ports';
import { Payments } from '../payments/use-cases';
import { inTransaction } from './database';

export class PostgresOrderUnitOfWork implements OrderUnitOfWork {
  constructor(
    private readonly pool: Pool,
    private readonly cards: CardGateway,
    private readonly paypal: PayPalGateway,
  ) {}

  run<T>(work: (transaction: OrderTransaction) => Promise<T>): Promise<T> {
    return inTransaction(this.pool, client => work({
      orders: new PostgresOrders(client),
      inventory: new Inventory(new PostgresCatalog(client)),
      payments: new Payments(this.cards, this.paypal, new PostgresPayments(client)),
      notifications: new PostgresNotificationStub(client),
    }));
  }
}
