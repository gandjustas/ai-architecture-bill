import { Actor } from '../../../../shared/domain/actor';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { DomainEventBus } from '../../../../shared/domain/events';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../../domain/payment-repository';
import { PaymentDeclinedError } from '../../domain/errors';
import { PaymentSucceededEvent } from '../events/payment-succeeded';
import { OrderGateway } from '../ports/order-gateway';
import { CardDetails, CardGateway } from '../ports/payment-gateway';
import { PaymentDto, toPaymentDto } from '../dto';

/**
 * Card payment: one synchronous step, in the order's currency. Creates a
 * pending payment, charges the card through the CardGateway port, completes
 * the payment and publishes the same PaymentSucceeded event as every other
 * method.
 */
export class PayOrderByCard {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: CardGateway,
    private readonly eventBus: DomainEventBus,
    private readonly ids: IdGenerator,
  ) {}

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
    if (order.status === 'delivered') {
      throw new ConflictError('Order is already paid and delivered');
    }
    if (await this.payments.hasSucceededForOrder(input.orderId)) {
      throw new ConflictError('Order is already paid');
    }

    const payment = Payment.create({
      id: this.ids.next(),
      orderId: input.orderId,
      userId: input.actor.userId,
      method: 'card',
      currency: order.currency,
      amountMinor: order.totalMinor,
      createdAt: new Date(),
    });

    try {
      const outcome = await this.gateway.charge({
        orderId: input.orderId,
        currency: order.currency,
        amountMinor: order.totalMinor,
        card: input.card,
      });
      payment.markSucceeded({
        gatewayTransactionId: outcome.transactionId,
        cardLast4: outcome.cardLast4,
      });
    } catch (error) {
      if (error instanceof PaymentDeclinedError) {
        payment.markFailed(error.message);
        await this.payments.save(payment);
      }
      throw error;
    }

    await this.payments.save(payment);
    await this.eventBus.publish(
      new PaymentSucceededEvent({
        orderId: payment.orderId,
        paymentId: payment.id,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
      }),
    );
    return toPaymentDto(payment);
  }
}
