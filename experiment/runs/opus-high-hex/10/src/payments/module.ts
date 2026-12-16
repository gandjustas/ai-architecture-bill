import type { Router } from 'express';
import type { OrdersApi } from '../orders/api/OrdersApi';
import type { SqlExecutor } from '../platform/db/PgDatabase';
import type {
  Clock,
  EventPublisher,
  EventSubscriber,
  IdGenerator,
  TransactionManager,
} from '../shared/application/ports';
import { CapturePayPalPayment } from './application/CapturePayPalPayment';
import { GetPayment, ListPayments } from './application/GetPayment';
import { PayOrder, type PayPalRedirectUrls } from './application/PayOrder';
import { RefundOrderPayment } from './application/RefundOrderPayment';
import { FakePaymentGateway } from './infrastructure/FakePaymentGateway';
import { subscribeToOrderEvents } from './infrastructure/OrderEventsSubscriber';
import { OrdersApiGateway } from './infrastructure/OrdersApiGateway';
import { FakePayPalApi } from './infrastructure/paypal/FakePayPalApi';
import { PayPalGatewayAdapter } from './infrastructure/paypal/PayPalGatewayAdapter';
import { createPayPalSandboxRouter } from './infrastructure/paypal/sandboxRoutes';
import { PgPaymentRepository } from './infrastructure/PgPaymentRepository';
import { createPaymentRouter } from './interface/http/paymentRoutes';

export interface PaymentsModule {
  readonly router: Router;
  /** Имитация страниц PayPal для заглушки; монтируется по адресу, переданному в paypal.sandboxPath. */
  readonly payPalSandboxRouter: Router;
}

/**
 * Сборка контекста payments. Реальные провайдеры подключаются заменой адаптеров:
 * карточный шлюз — другой реализацией CardPaymentGateway, PayPal — HTTP-клиентом PayPalOrdersApi.
 */
export function createPaymentsModule(deps: {
  db: SqlExecutor;
  tx: TransactionManager;
  ids: IdGenerator;
  clock: Clock;
  publisher: EventPublisher;
  subscriber: EventSubscriber;
  ordersApi: OrdersApi;
  paypal: PayPalRedirectUrls & { sandboxBaseUrl: string };
}): PaymentsModule {
  const orders = new OrdersApiGateway(deps.ordersApi);
  const payments = new PgPaymentRepository(deps.db);
  const cardGateway = new FakePaymentGateway();
  const payPalApi = new FakePayPalApi(deps.paypal.sandboxBaseUrl);
  const payPalGateway = new PayPalGatewayAdapter(payPalApi);

  subscribeToOrderEvents(
    deps.subscriber,
    new RefundOrderPayment(payments, cardGateway, payPalGateway, deps.publisher, deps.tx, deps.clock),
  );

  return {
    router: createPaymentRouter({
      payOrder: new PayOrder({
        orders,
        payments,
        cardGateway,
        payPalGateway,
        payPalUrls: { returnUrl: deps.paypal.returnUrl, cancelUrl: deps.paypal.cancelUrl },
        events: deps.publisher,
        tx: deps.tx,
        ids: deps.ids,
        clock: deps.clock,
      }),
      capturePayPalPayment: new CapturePayPalPayment(orders, payments, payPalGateway, deps.publisher, deps.tx, deps.clock),
      getPayment: new GetPayment(payments),
      listPayments: new ListPayments(payments),
    }),
    payPalSandboxRouter: createPayPalSandboxRouter(payPalApi),
  };
}
