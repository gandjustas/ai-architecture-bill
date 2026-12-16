import { validationError } from '../../shared/kernel/errors';
import { Currency } from '../../shared/kernel/money';
import { Card } from '../domain/card';
import { Payment, PaymentMethodType } from '../domain/payment';
import { PayPalAccount } from '../domain/paypal-account';
import { PaymentMethodDetails } from '../index';
import { CardProcessor, PayPalGateway, ProviderRefundResult } from './ports';

/** What a payment method reports back; the service turns it into a recorded Payment. */
export interface MethodOutcome {
  readonly approved: boolean;
  readonly declineReason?: string;
  readonly cardLast4?: string;
  readonly payerEmail?: string;
  readonly externalReference?: string;
}

/**
 * One strategy per way of paying. Adding a method means adding a strategy and
 * registering it; the charging and refunding flows themselves do not change.
 */
export interface PaymentContext {
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly paymentId: string;
  readonly now: Date;
}

export interface PaymentMethodStrategy {
  readonly type: PaymentMethodType;
  pay(
    context: PaymentContext,
    method: PaymentMethodDetails,
  ): Promise<MethodOutcome>;
  /** Returns the money of `payment` through the same provider that took it. */
  /** Returns `amountKopecks` (at most what the payment took, minus earlier refunds) of the payment. */
  refund(payment: Payment, amountKopecks: number, reason: string): Promise<ProviderRefundResult>;
}

export class CardPaymentMethod implements PaymentMethodStrategy {
  readonly type = 'card';

  constructor(private readonly processor: CardProcessor) {}

  async pay(context: PaymentContext, method: PaymentMethodDetails): Promise<MethodOutcome> {
    if (method.type !== 'card') {
      throw validationError('unsupported_payment_method', 'expected a card payment');
    }
    const card = Card.create(method.card, context.now);
    const result = await this.processor.authorize({
      amountKopecks: context.amountKopecks,
      currency: context.currency,
      card,
      reference: context.paymentId,
    });
    return { ...result, cardLast4: card.last4 };
  }

  refund(payment: Payment, amountKopecks: number, reason: string): Promise<ProviderRefundResult> {
    return this.processor.refund({
      reference: payment.id,
      amountKopecks,
      currency: payment.currency,
      reason,
    });
  }
}

export class PayPalPaymentMethod implements PaymentMethodStrategy {
  readonly type = 'paypal';

  constructor(private readonly gateway: PayPalGateway) {}

  async pay(context: PaymentContext, method: PaymentMethodDetails): Promise<MethodOutcome> {
    if (method.type !== 'paypal') {
      throw validationError('unsupported_payment_method', 'expected a PayPal payment');
    }
    const account = PayPalAccount.create(method.paypal?.email);
    const order = await this.gateway.createOrder({
      amountKopecks: context.amountKopecks,
      currency: context.currency,
      reference: context.paymentId,
    });
    const capture = await this.gateway.capture({
      paypalOrderId: order.paypalOrderId,
      payerEmail: account.email,
    });
    return {
      approved: capture.completed,
      declineReason: capture.declineReason,
      payerEmail: account.email,
      // the capture id is what PayPal needs to refund the payment later
      externalReference: capture.captureId ?? order.paypalOrderId,
    };
  }

  async refund(payment: Payment, amountKopecks: number, reason: string): Promise<ProviderRefundResult> {
    if (!payment.externalReference) {
      return { succeeded: false, failureReason: 'missing_paypal_capture' };
    }
    return this.gateway.refundCapture({
      captureId: payment.externalReference,
      amountKopecks,
      currency: payment.currency,
      reason,
    });
  }
}
