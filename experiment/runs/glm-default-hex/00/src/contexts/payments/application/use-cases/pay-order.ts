import { Actor } from '../../../../shared/domain/actor';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { DomainEventBus } from '../../../../shared/domain/events';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../../domain/payment-repository';
import { PaymentDeclinedError } from '../../domain/errors';
import { PaymentSucceededEvent } from '../events/payment-succeeded';
import { OrderGateway } from '../ports/order-gateway';
import { CardDetails, PaymentGateway } from '../ports/payment-gateway';

export interface PaymentDto {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: 'succeeded' | 'failed';
  cardLast4: string | null;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

function toPaymentDto(payment: Payment): PaymentDto {
  return {
    id: payment.id,
    orderId: payment.orderId,
    amountKopecks: payment.amountKopecks,
    status: payment.status,
    cardLast4: payment.cardLast4,
    gatewayTransactionId: payment.gatewayTransactionId,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}

export class PayOrder {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly eventBus: DomainEventBus,
    private readonly ids: IdGenerator,
  ) {}

  /**
   * Charges the buyer's card for an order.
   * 1. Resolve the order through the OrderGateway port (ownership + status).
   * 2. Guard against double charging (idempotency).
   * 3. Charge via the PaymentGateway port (stub or real provider).
   * 4. Persist the payment and publish PaymentSucceeded; the orders context
   *    marks the order as paid by subscribing to that event.
   */
  async execute(input: { actor: Actor; orderId: string; card: CardDetails }): Promise<PaymentDto> {
    const order = await this.orders.getOrderById(input.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.userId !== input.actor.userId) {
      throw new ForbiddenError('You can only pay for your own orders');
    }
    if (order.status === 'paid') {
      throw new ConflictError('Order is already paid');
    }
    if (order.status === 'canceled') {
      throw new ConflictError('Order is canceled');
    }
    if (await this.payments.hasSucceededForOrder(input.orderId)) {
      throw new ConflictError('Order is already paid');
    }

    let payment: Payment;
    try {
      const outcome = await this.gateway.charge({
        orderId: input.orderId,
        amountKopecks: order.totalKopecks,
        card: input.card,
      });
      payment = Payment.succeed({
        id: this.ids.next(),
        orderId: input.orderId,
        userId: input.actor.userId,
        amountKopecks: order.totalKopecks,
        cardLast4: outcome.cardLast4,
        gatewayTransactionId: outcome.transactionId,
        createdAt: new Date(),
      });
    } catch (error) {
      if (error instanceof PaymentDeclinedError) {
        const failed = Payment.fail({
          id: this.ids.next(),
          orderId: input.orderId,
          userId: input.actor.userId,
          amountKopecks: order.totalKopecks,
          failureReason: error.message,
          createdAt: new Date(),
        });
        await this.payments.save(failed);
      }
      throw error;
    }

    await this.payments.save(payment);
    await this.eventBus.publish(
      new PaymentSucceededEvent({
        orderId: payment.orderId,
        paymentId: payment.id,
        amountKopecks: payment.amountKopecks,
      }),
    );
    return toPaymentDto(payment);
  }
}
