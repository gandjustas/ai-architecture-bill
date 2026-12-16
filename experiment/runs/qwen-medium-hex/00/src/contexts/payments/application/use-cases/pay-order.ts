import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError } from '../../../../shared/domain/errors';
import { EventBus } from '../../../../shared/application/event-bus';
import { assertValidCard, CardDetails, Payment } from '../../domain/payment';
import { PAYMENT_SUCCEEDED_EVENT, PaymentSucceededEvent } from '../events';
import { OrdersPort } from '../ports/orders-port';
import { PaymentGateway } from '../ports/payment-gateway';
import { PaymentRepository } from '../ports/payment-repository';

export interface PayOrderInput {
  orderId: string;
  userId: string;
  card: CardDetails;
}

export class PayOrder {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly events: EventBus
  ) {}

  async execute(input: PayOrderInput): Promise<Payment> {
    assertValidCard(input.card);

    const order = await this.orders.getOrderForPayment(input.orderId);
    if (order.userId !== input.userId) {
      throw new ForbiddenError('You can only pay your own orders');
    }
    if (order.status !== 'pending_payment') {
      throw new ConflictError(`Order is already ${order.status}`);
    }

    const charge = await this.gateway.charge({
      amountKopecks: order.totalKopecks,
      card: input.card,
    });

    const payment: Payment = {
      id: randomUUID(),
      orderId: order.id,
      amountKopecks: order.totalKopecks,
      status: charge.approved ? 'succeeded' : 'failed',
      createdAt: new Date(),
    };
    await this.payments.add(payment);

    if (payment.status === 'succeeded') {
      const event: PaymentSucceededEvent = {
        type: PAYMENT_SUCCEEDED_EVENT,
        occurredAt: new Date(),
        orderId: order.id,
        paymentId: payment.id,
      };
      await this.events.publish(event);
    }
    return payment;
  }
}
