import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Pool } from 'pg';
import { catalogRouter } from './contexts/catalog/adapters/http.js';
import { CatalogUseCases, ManageStock } from './contexts/catalog/application/use-cases.js';
import { PostgresProducts } from './contexts/catalog/infrastructure/postgres.js';
import { cartRouter, ordersRouter } from './contexts/orders/adapters/http.js';
import type { OrderUnitOfWork } from './contexts/orders/application/ports.js';
import { CartUseCases, OrderUseCases } from './contexts/orders/application/use-cases.js';
import { PostgresCarts, PostgresOrders } from './contexts/orders/infrastructure/postgres.js';
import { PostgresNotificationStub } from './contexts/orders/infrastructure/postgres-notification-stub.js';
import { paymentsRouter } from './contexts/payments/adapters/http.js';
import { ChargeCard } from './contexts/payments/application/charge-card.js';
import { ListPayments } from './contexts/payments/application/list-payments.js';
import { PayForOrder } from './contexts/payments/application/pay-for-order.js';
import { RefundPayment } from './contexts/payments/application/refund-payment.js';
import { StubCardGateway } from './contexts/payments/infrastructure/stub-gateway.js';
import { StubPayPalOrders } from './contexts/payments/infrastructure/stub-paypal-orders.js';
import { usersRouter } from './contexts/users/adapters/http.js';
import { RegisterUser, UserSessions } from './contexts/users/application/use-cases.js';
import { passwords, sessionTokens } from './contexts/users/infrastructure/crypto.js';
import { PostgresSessions, PostgresUsers } from './contexts/users/infrastructure/postgres.js';
import { handleError } from './http/errors.js';
import { authenticate } from './http/security.js';
import { inTransaction } from './infrastructure/postgres.js';
import { AppError } from './shared/errors.js';

export function createApp(pool: Pool) {
  const now = () => new Date();
  const users = new PostgresUsers(pool);
  const register = new RegisterUser(users, passwords, randomUUID);
  const sessions = new UserSessions(users, new PostgresSessions(pool), passwords, sessionTokens, now);
  const authenticated = authenticate(sessions);
  const catalog = new CatalogUseCases(new PostgresProducts(pool), randomUUID);

  const transactions: OrderUnitOfWork = {
    run: work => inTransaction(pool, database => work({
      carts: new PostgresCarts(database),
      orders: new PostgresOrders(database),
      inventory: new ManageStock(new PostgresProducts(database)),
      notifications: new PostgresNotificationStub(database),
    })),
  };
  const carts = new CartUseCases(new PostgresCarts(pool), transactions, {
    async requireProduct(id) {
      await catalog.get(id);
    },
  });
  const cards = new StubCardGateway();
  const paypal = new StubPayPalOrders();
  const orderRepository = new PostgresOrders(pool);
  const orders = new OrderUseCases(
    orderRepository,
    transactions,
    new PayForOrder(new ChargeCard(cards), paypal),
    new RefundPayment(cards, paypal),
    new PostgresNotificationStub(pool),
    randomUUID,
    now,
  );

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.use('/auth', usersRouter(register, sessions));
  app.use('/products', catalogRouter(catalog, authenticated));
  app.use('/cart', cartRouter(carts, authenticated));
  app.use('/orders', ordersRouter(orders, authenticated));
  app.use('/payments', paymentsRouter(new ListPayments(orderRepository), authenticated));
  app.use((_request, _response, next) => next(new AppError('NOT_FOUND', 'Route not found')));
  app.use(handleError);
  return app;
}
