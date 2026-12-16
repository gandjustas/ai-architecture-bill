import { randomUUID } from 'crypto';
import { createPayment, markPaymentFailed, markPaymentSucceeded, Payment } from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { PaymentGateway } from '../../domain/payments/paymentGateway';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { EventBus, EVENT_ORDER_PAID, OrderPaidEvent } from '../../domain/shared/events';
import { ConflictError, ForbiddenError, NotFoundError, PaymentDeclinedError, ValidationError } from '../../domain/shared/errors';

export interface PayOrderCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
}

/**
 * Pays an order via the payment gateway (mock). On success the order is marked
 * paid by the orders context through the `order_paid` domain event.
 */
export class PayOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly eventBus: EventBus,
  ) {}

  async execute(command: PayOrderCommand): Promise<Payment> {
    if (!command.orderId) throw new ValidationError('orderId is required');

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role !== 'admin' && order.userId !== command.userId) {
      throw new ForbiddenError('You can only pay your own orders');
    }
    if (order.status === 'cancelled') throw new ConflictError('Cannot pay a cancelled order');
    if (order.status === 'paid') {
      // Already paid — return the existing payment, do not re-charge.
      const existing = await this.payments.findByOrderId(order.id);
      if (existing && existing.status === 'succeeded') return existing;
      throw new ConflictError('Order is already paid');
    }

    const payment = createPayment({ id: randomUUID(), orderId: order.id, amountKopecks: order.totalKopecks });
    await this.payments.save(payment);

    const result = await this.gateway.charge({
      paymentId: payment.id,
      orderId: order.id,
      amountKopecks: payment.amountKopecks,
      currency: 'RUB',
    });

    if (result.status !== 'succeeded') {
      const failed = markPaymentFailed(payment);
      await this.payments.save(failed);
      throw new PaymentDeclinedError('Payment was declined by the gateway');
    }

    const succeeded = markPaymentSucceeded(payment, result.transactionId ?? `mock-${payment.id}`);
    const saved = await this.payments.save(succeeded);

    const event: OrderPaidEvent = {
      eventName: EVENT_ORDER_PAID,
      occurredAt: new Date(),
      orderId: order.id,
      paymentId: saved.id,
      amountKopecks: saved.amountKopecks,
    };
    await this.eventBus.publish(event);

    return saved;
  }
}
