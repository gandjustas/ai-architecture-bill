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
import { PaypalGateway } from '../ports/payment-gateway';
import { PaymentDto, toPaymentDto } from '../dto';

export interface InitiatePaypalOutput {
  /** Payment record in "pending" status; finish it via POST /payments/paypal/:paymentId/capture. */
  payment: PaymentDto;
  /** URL where the buyer would approve the payment at PayPal (stub URL). */
  approvalUrl: string;
}

/**
 * PayPal step 1: create an approval session at PayPal's API for a part of
 * the order total (or the whole remaining amount) and record a pending
 * payment referencing it (gatewayReference = approvalId).
 */
export class InitiatePaypalPayment {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaypalGateway,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: {
    actor: Actor;
    orderId: string;
    amountMinor?: number;
  }): Promise<InitiatePaypalOutput> {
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

    // The payment entity is created first: this validates the part amount
    // before any provider interaction.
    const payment = Payment.create({
      id: this.ids.next(),
      orderId: input.orderId,
      userId: input.actor.userId,
      region: order.region,
      method: 'paypal',
      currency: order.currency,
      amountMinor,
      createdAt: new Date(),
    });
    const approval = await this.gateway.createApproval({
      orderId: input.orderId,
      currency: order.currency,
      amountMinor,
    });
    payment.attachGatewayReference(approval.approvalId);
    await this.payments.save(payment);

    return { payment: toPaymentDto(payment), approvalUrl: approval.approvalUrl };
  }
}

/**
 * PayPal step 2: the buyer has approved the payment at PayPal (in the stub
 * this is simply skipped); capture the funds, complete the payment and —
 * when the order becomes fully paid — publish PaymentSucceeded.
 */
export class CapturePaypalPayment {
  constructor(
    private readonly orders: OrderGateway,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaypalGateway,
    private readonly eventBus: DomainEventBus,
  ) {}

  async execute(input: { actor: Actor; paymentId: string }): Promise<PaymentDto> {
    const payment = await this.payments.findById(input.paymentId);
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    if (payment.userId !== input.actor.userId) {
      throw new ForbiddenError('You can only manage your own payments');
    }
    if (payment.method !== 'paypal') {
      throw new ConflictError('This payment is not a PayPal payment');
    }
    if (payment.status !== 'pending') {
      throw new ConflictError(`Payment is already ${payment.status}`);
    }

    const order = await this.orders.getOrderById(payment.orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }
    if (order.status !== 'pending_payment') {
      throw new ConflictError('Order is not awaiting payment');
    }

    // Confirmation is serialized per order (advisory lock): the confirmed
    // total must never exceed the order total — overpayment is forbidden.
    const confirmedTotal = await this.payments.withOrderPaymentLock(payment.orderId, async () => {
      const lockedSum = await this.payments.sumSucceededMinor(payment.orderId);
      const lockedRemaining = order.totalMinor - lockedSum;
      if (lockedRemaining <= 0) {
        payment.markFailed('order is already fully paid');
        await this.payments.save(payment);
        throw new ConflictError('Order is already paid');
      }
      if (payment.amountMinor > lockedRemaining) {
        payment.markFailed('overpayment: the order was paid by another payment first');
        await this.payments.save(payment);
        throw new OverpaymentError(
          `Payment amount ${payment.amountMinor} minor exceeds the remaining ${lockedRemaining} minor units`,
          { amountMinor: payment.amountMinor, remainingMinor: lockedRemaining, currency: payment.currency },
        );
      }
      try {
        const outcome = await this.gateway.capturePayment(payment.gatewayReference ?? '');
        payment.markSucceeded({ gatewayTransactionId: outcome.transactionId });
      } catch (error) {
        if (error instanceof PaymentDeclinedError) {
          payment.markFailed(error.message);
          await this.payments.save(payment);
        }
        throw error;
      }
      await this.payments.save(payment);
      return lockedSum + payment.amountMinor;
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
