import { Currency } from '../../../shared/domain/currency';
import { ValidationError } from '../../../shared/domain/errors';
import { Card, PaymentMethod } from '../../domain/Payment';
import { CardPaymentGateway, PayPalGateway, PaymentMethodProcessor, ProcessResult, RefundResult } from '../ports/ports';

export interface CardDetails { number: string; expMonth: number; expYear: number; cvc: string; }
export interface PayPalDetails { payerEmail: string; }

export class CardProcessor implements PaymentMethodProcessor {
  readonly method: PaymentMethod = 'card';
  constructor(private gateway: CardPaymentGateway) {}

  async process(req: { amountKopecks: number; currency: Currency; reference: string; details: unknown; now: Date }): Promise<ProcessResult> {
    const card = Card.create(req.details as CardDetails, req.now);
    const r = await this.gateway.charge({ amountKopecks: req.amountKopecks, currency: req.currency, card, reference: req.reference });
    const payerRef = `****${card.last4}`;
    return r.success
      ? { success: true, transactionId: r.transactionId, payerRef }
      : { success: false, reason: r.reason, payerRef };
  }

  async refund(req: { transactionId: string; amountKopecks: number; currency: Currency }): Promise<RefundResult> {
    const r = await this.gateway.refund(req);
    return r.success ? { success: true, transactionId: r.refundTransactionId } : r;
  }
}

export class PayPalProcessor implements PaymentMethodProcessor {
  readonly method: PaymentMethod = 'paypal';
  constructor(private gateway: PayPalGateway) {}

  async process(req: { amountKopecks: number; currency: Currency; reference: string; details: unknown }): Promise<ProcessResult> {
    const email = ((req.details as PayPalDetails)?.payerEmail ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError('Некорректный email PayPal');
    const { paypalOrderId } = await this.gateway.createOrder({
      amountKopecks: req.amountKopecks, currency: req.currency, reference: req.reference, payerEmail: email,
    });
    const capture = await this.gateway.captureOrder(paypalOrderId);
    return capture.status === 'COMPLETED'
      ? { success: true, transactionId: capture.captureId, payerRef: email }
      : { success: false, reason: capture.reason, payerRef: email };
  }

  // transactionId платежа PayPal - это captureId
  async refund(req: { transactionId: string; amountKopecks: number; currency: Currency }): Promise<RefundResult> {
    const r = await this.gateway.refundCapture(req.transactionId, req.amountKopecks, req.currency);
    return r.status === 'COMPLETED' ? { success: true, transactionId: r.refundId } : { success: false, reason: r.reason };
  }
}
