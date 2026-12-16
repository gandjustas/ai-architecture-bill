import type { Router } from 'express';
import type { OrdersApi } from '../orders/api/OrdersApi';
import type { SqlExecutor } from '../platform/db/PgDatabase';
import type { Clock, EventPublisher, IdGenerator, TransactionManager } from '../shared/application/ports';
import type { PaymentGateway } from './application/ports';
import { PayOrder } from './application/PayOrder';
import { FakePaymentGateway } from './infrastructure/FakePaymentGateway';
import { OrdersApiGateway } from './infrastructure/OrdersApiGateway';
import { PgPaymentRepository } from './infrastructure/PgPaymentRepository';
import { createPaymentRouter } from './interface/http/paymentRoutes';

export interface PaymentsModule {
  readonly router: Router;
}

/** Сборка контекста payments. Реальный эквайринг подключается заменой адаптера PaymentGateway. */
export function createPaymentsModule(deps: {
  db: SqlExecutor;
  tx: TransactionManager;
  ids: IdGenerator;
  clock: Clock;
  publisher: EventPublisher;
  ordersApi: OrdersApi;
  gateway?: PaymentGateway;
}): PaymentsModule {
  const payOrder = new PayOrder(
    new OrdersApiGateway(deps.ordersApi),
    new PgPaymentRepository(deps.db),
    deps.gateway ?? new FakePaymentGateway(),
    deps.publisher,
    deps.tx,
    deps.ids,
    deps.clock,
  );
  return { router: createPaymentRouter({ payOrder }) };
}
