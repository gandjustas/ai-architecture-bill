import { Actor } from '../../../../shared/domain/actor';
import { ConflictError, ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { DomainEventBus } from '../../../../shared/domain/events';
import { IdGenerator } from '../../../../shared/domain/id-generator';
import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../../domain/payment-repository';
import { OverpaymentError, PaymentDeclinedError } from '../../domain/errors';
import { ensurePayableAmount, ensureWithinRemaining } from '../../domain/payment-limits';
import { PaymentSucceededEvent } from '../events/payment-succeeded';
import { OrderGateway } from '../ports/order-gateway';
import { CardChargeOutcome, CardDetails, CardGateway } from '../ports/payment-gateway';
import { PaymentDto, toPaymentDto } from '../dto';

/**
 * Card payment, in the order's currency. The order may be paid in parts:
 * without amountMinor the whole remaining amount is charged; an explicit
 * amount must not exceed the remaining (overpayment is forbidden).
 * The order becomes paid when the sum of successful payments reaches the
 * order total (post-discount) — that is when PaymentSucceeded is published
 * and the orders context marks it paid.
 */
export class PayOrderByCard {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: CardGateway,
    private readonly eventBus: DomainEventBus,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: {
    actor: Actor;
    orderId: string;
    amountMinor?: number;
    card: CardDetails;
  }): Promise<PaymentDto> {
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
    // Business rule: the order total (after discount) must meet the minimum.
    ensurePayableAmount(order.totalMinor, order.currency);

    const confirmedSum = await this.payments.sumSucceededMinor(input.orderId);
    const remainingMinor = order.totalMinor - confirmedSum;
    if (remainingMinor <= 0) {
      throw new ConflictError('Order is already paid');
    }
    const amountMinor = input.amountMinor ?? remainingMinor;
    ensureWithinRemaining(amountMinor, remainingMinor, order.currency);

    const payment = Payment.create({
      id: this.ids.next(),
      orderId: input.orderId,
      userId: input.actor.userId,
      region: order.region,
      method: 'card',
      currency: order.currency,
      amountMinor,
      createdAt: new Date(),
    });

    let chargeOutcome: CardChargeOutcome;
    try {
      chargeOutcome = await this.gateway.charge({
        orderId: input.orderId,
        currency: order.currency,
        amountMinor,
        card: input.card,
      });
    } catch (error) {
      if (error instanceof PaymentDeclinedError) {
        payment.markFailed(error.message);
        await this.payments.save(payment);
      }
      throw error;
    }

    // Confirmation is serialized per order (advisory lock): the confirmed
    // total must never exceed the order total — overpayment is forbidden.
    const confirmedTotal = await this.payments.withOrderPaymentLock(input.orderId, async () => {
      const lockedSum = await this.payments.sumSucceededMinor(input.orderId);
      const lockedRemaining = order.totalMinor - lockedSum;
      if (amountMinor > lockedRemaining) {
        // Lost the race — another payment confirmed first: undo the charge.
        await this.gateway
          .refund({
            transactionId: chargeOutcome.transactionId,
            currency: order.currency,
            amountMinor,
          })
          .catch(() => undefined);
        payment.markFailed('overpayment: the order was fully paid by another payment first');
        await this.payments.save(payment);
        throw new OverpaymentError(
          `Payment amount ${amountMinor} minor exceeds the remaining ${lockedRemaining} minor units`,
          { amountMinor, remainingMinor: lockedRemaining, currency: order.currency },
        );
      }
      payment.markSucceeded({
        gatewayTransactionId: chargeOutcome.transactionId,
        cardLast4: chargeOutcome.cardLast4,
      });
      await this.payments.save(payment);
      return lockedSum + amountMinor;
    });

    if (confirmedTotal >= order.totalMinor) {
      await this.eventBus.publish(
        new PaymentSucceededEvent({
          orderId: payment.orderId,
          paymentId: payment.id,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          confirmedTotalMinor: confirmedTotal,
          orderTotalMinor: order.totalMinor,
        }),
      );
    }
    return toPaymentDto(payment);
  }
}
