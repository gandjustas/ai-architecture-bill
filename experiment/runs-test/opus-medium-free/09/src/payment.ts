import { randomUUID } from 'crypto';
import { Currency, isCurrency } from './currency';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}

export interface ChargeRequest {
  amountKopecks: number;
  currency: Currency;
  card: CardDetails;
  description: string;
}

export type ChargeResult = { success: true; transactionId: string } | { success: false; reason: string };

export interface RefundRequest {
  /** Transaction id returned by charge(). */
  transactionId: string;
  amountKopecks: number;
  currency: Currency;
  /** Why the money is returned (shown on the buyer's statement / in the gateway dashboard). */
  reason: string;
  /** Retrying with the same key returns the original refund instead of refunding twice. */
  idempotencyKey: string;
}

export type RefundResult = { success: true; refundId: string } | { success: false; reason: string };

export interface PaymentGateway {
  charge(req: ChargeRequest): Promise<ChargeResult>;
  refund(req: RefundRequest): Promise<RefundResult>;
}

/** Card number that the stub gateway always declines. */
export const DECLINED_TEST_CARD = '4000000000000002';

/** Stub payment gateway: approves any valid card except DECLINED_TEST_CARD. No real money moves. */
export class StubPaymentGateway implements PaymentGateway {
  private readonly charges = new Map<string, { amountKopecks: number; currency: Currency; refundedKopecks: number }>();
  private readonly refunds = new Map<string, RefundResult>();

  async charge(req: ChargeRequest): Promise<ChargeResult> {
    if (!isCurrency(req.currency)) return { success: false, reason: `Unsupported currency ${req.currency}` };
    if (req.card.number === DECLINED_TEST_CARD) {
      return { success: false, reason: 'Card declined: insufficient funds' };
    }
    const transactionId = `stub_${randomUUID()}`;
    this.charges.set(transactionId, { amountKopecks: req.amountKopecks, currency: req.currency, refundedKopecks: 0 });
    return { success: true, transactionId };
  }

  async refund(req: RefundRequest): Promise<RefundResult> {
    const prior = this.refunds.get(req.idempotencyKey);
    if (prior) return prior;
    if (!req.transactionId.startsWith('stub_')) return { success: false, reason: 'Unknown transaction' };
    // Charges made before a restart are unknown to the in-memory stub; treat them as refundable.
    const charge = this.charges.get(req.transactionId) ?? {
      amountKopecks: req.amountKopecks,
      currency: req.currency,
      refundedKopecks: 0,
    };
    if (req.currency !== charge.currency) {
      return { success: false, reason: `Refund currency ${req.currency} differs from charge currency ${charge.currency}` };
    }
    if (req.amountKopecks <= 0 || charge.refundedKopecks + req.amountKopecks > charge.amountKopecks) {
      return { success: false, reason: 'Refund amount exceeds the charged amount' };
    }
    charge.refundedKopecks += req.amountKopecks;
    this.charges.set(req.transactionId, charge);
    const result: RefundResult = { success: true, refundId: `stub_re_${randomUUID()}` };
    this.refunds.set(req.idempotencyKey, result);
    return result;
  }
}

export function luhnValid(num: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = num.length - 1; i >= 0; i--) {
    let d = num.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Validates raw card input; returns the normalized card or an error message. */
export function parseCard(body: unknown, now = new Date()): CardDetails | string {
  if (typeof body !== 'object' || body === null) return 'Card details are required';
  const b = body as Record<string, unknown>;
  const number = typeof b.cardNumber === 'string' ? b.cardNumber.replace(/[\s-]/g, '') : '';
  if (!/^\d{12,19}$/.test(number) || !luhnValid(number)) return 'Invalid card number';
  const expMonth = Number(b.expMonth);
  const expYear = Number(b.expYear);
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12) return 'Invalid expiry month';
  if (!Number.isInteger(expYear) || expYear < 2000 || expYear > 2100) return 'Invalid expiry year';
  const curYear = now.getUTCFullYear();
  const curMonth = now.getUTCMonth() + 1;
  if (expYear < curYear || (expYear === curYear && expMonth < curMonth)) return 'Card expired';
  const cvc = typeof b.cvc === 'string' ? b.cvc : '';
  if (!/^\d{3,4}$/.test(cvc)) return 'Invalid CVC';
  return { number, expMonth, expYear, cvc };
}
