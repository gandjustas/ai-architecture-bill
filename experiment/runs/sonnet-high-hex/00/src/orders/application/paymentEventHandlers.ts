import { Clock, EventBus, TransactionManager } from '../../shared/kernel/ports';
import { NotFoundError } from '../../shared/kernel/errors';
import { PAYMENT_FAILED, PAYMENT_SUCCEEDED, PaymentFailed, PaymentSucceeded } from '../../payments/public-events';
import { OrderRepository } from './ports';

/** Реакция контекста orders на события контекста payments. */
export class PaymentEventHandlers {
  constructor(
    private readonly orders: OrderRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  register(bus: EventBus): void {
    bus.subscribe<PaymentSucceeded>(PAYMENT_SUCCEEDED, (event) => this.onSucceeded(event));
    bus.subscribe<PaymentFailed>(PAYMENT_FAILED, (event) => this.onFailed(event));
  }

  private onSucceeded(event: PaymentSucceeded): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.orders.findById(event.orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      order.completePayment(this.clock.now());
      await this.orders.save(order);
    });
  }

  private onFailed(event: PaymentFailed): Promise<void> {
    return this.tx.run(async () => {
      const order = await this.orders.findById(event.orderId, { forUpdate: true });
      if (!order) throw new NotFoundError('Order not found');
      order.failPayment();
      await this.orders.save(order);
    });
  }
}
