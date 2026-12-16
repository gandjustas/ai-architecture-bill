import { randomUUID } from 'crypto';
import { Currency } from '../../shared/domain/currency';
import { ChargeResult, PaymentMethodProcessor, PreparedPayment } from '../application/ports';
import { Card, parseCard, parsePayPal } from '../domain/Payment';
import { StubPaymentGateway } from './StubPaymentGateway';

/** Card method: adapts the card gateway (single "charge" call) to the generic processor port. */
export class CardProcessor implements PaymentMethodProcessor {
  readonly method = 'card';
  constructor(private gateway: StubPaymentGateway = new StubPaymentGateway()) {}
  prepare(input: unknown, now: Date): PreparedPayment {
    const card = parseCard(input, now);
    return { label: card.number.slice(-4), data: card };
  }
  charge(req: { amountCents: number; currency: Currency; payment: PreparedPayment; idempotencyKey: string }): Promise<ChargeResult> {
    return this.gateway.charge({ amountCents: req.amountCents, currency: req.currency, card: req.payment.data as Card });
  }
  refund(req: { reference: string; amountCents: number; currency: Currency; reason: string }) {
    return this.gateway.refund(req.reference, req.amountCents, req.currency, req.reason);
  }
}

function paypalAmount(amountCents: number, currency: Currency) {
  return { currency, value: `${Math.floor(amountCents / 100)}.${String(amountCents % 100).padStart(2, '0')}` };
}

/** PayPal REST-like API (stub): two-step flow createOrder -> capture, refund by capture id. */
export interface PayPalApi {
  createOrder(req: { amount: { currency: Currency; value: string }; requestId: string }): Promise<{ id: string }>;
  capture(orderId: string, payerEmail: string): Promise<{ status: 'COMPLETED' | 'DECLINED'; captureId?: string; reason?: string }>;
  /** note_to_payer carries the human-readable refund reason. */
  refundCapture(captureId: string, amount: { currency: Currency; value: string }, noteToPayer: string): Promise<string>;
}

/** Stub: payers whose e-mail starts with "declined@" are rejected. */
export class StubPayPalApi implements PayPalApi {
  readonly refunds: { captureId: string; currency: Currency; value: string; noteToPayer: string }[] = [];
  async createOrder(): Promise<{ id: string }> { return { id: `PP-ORDER-${randomUUID()}` }; }
  async capture(_orderId: string, payerEmail: string) {
    if (payerEmail.startsWith('declined@')) return { status: 'DECLINED' as const, reason: 'paypal payer declined' };
    return { status: 'COMPLETED' as const, captureId: `PP-CAP-${randomUUID()}` };
  }
  async refundCapture(captureId: string, amount: { currency: Currency; value: string }, noteToPayer: string) { this.refunds.push({ captureId, ...amount, noteToPayer }); return `PP-REFUND-${randomUUID()}`; }
}

export class PayPalProcessor implements PaymentMethodProcessor {
  readonly method = 'paypal';
  constructor(private api: PayPalApi = new StubPayPalApi()) {}
  prepare(input: unknown): PreparedPayment {
    const acc = parsePayPal(input);
    return { label: acc.email, data: acc };
  }
  async charge(req: { amountCents: number; currency: Currency; payment: PreparedPayment; idempotencyKey: string }): Promise<ChargeResult> {
    const order = await this.api.createOrder({ amount: paypalAmount(req.amountCents, req.currency), requestId: req.idempotencyKey });
    const cap = await this.api.capture(order.id, (req.payment.data as { email: string }).email);
    return cap.status === 'COMPLETED'
      ? { success: true, reference: cap.captureId!, reason: null }
      : { success: false, reference: null, reason: cap.reason ?? 'paypal payment declined' };
  }
  refund(req: { reference: string; amountCents: number; currency: Currency; reason: string }) {
    return this.api.refundCapture(req.reference, paypalAmount(req.amountCents, req.currency), req.reason);
  }
}
