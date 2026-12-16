import { randomUUID } from 'node:crypto';
import type { Currency } from '../money';

export interface CardDetails {
  number: string;
  expMonth: number;
  expYear: number;
  cvc: string;
  holder?: string;
}

export interface ChargeRequest {
  orderId: number;
  amountMinor: number;
  currency: Currency;
  card: CardDetails;
}

export type ChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'declined'; reason: string };

export interface RefundRequest {
  transactionId: string;
  amountMinor: number;
  currency: Currency;
  reason: string;
  /** Same key, same refund: protects against double refunds on retries. */
  idempotencyKey: string;
}

export type RefundResult =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

export interface PaymentGateway {
  charge(req: ChargeRequest): Promise<ChargeResult>;
  refund(req: RefundRequest): Promise<RefundResult>;
}

/** Test card numbers understood by the stub gateway. */
export const STUB_CARDS = {
  success: '4242424242424242',
  declined: '4000000000000002',
  insufficientFunds: '4000000000009995',
  /** Charges succeed, refunds are refused (e.g. the card account was closed). */
  refundFails: '4000000000005126',
} as const;

/**
 * Payment gateway stub. Approves every card except the special test numbers
 * above, which are declined with a fixed reason. No network calls are made.
 */
export class StubPaymentGateway implements PaymentGateway {
  private readonly charges = new Map<
    string,
    { amountMinor: number; currency: Currency; cardNumber: string; refundedMinor: number }
  >();
  private readonly refunds = new Map<string, RefundResult>();
  private readonly refundReasons = new Map<string, string>();

  async refund(req: RefundRequest): Promise<RefundResult> {
    const previous = this.refunds.get(req.idempotencyKey);
    if (previous) return previous;
    // The stub keeps charges in memory only; a charge it does not know (e.g. made before a
    // restart) is treated as refundable.
    const charge = this.charges.get(req.transactionId);
    let result: RefundResult;
    if (charge?.cardNumber === STUB_CARDS.refundFails) {
      result = { status: 'failed', reason: 'refund_not_possible' };
    } else if (charge && req.currency !== charge.currency) {
      result = { status: 'failed', reason: 'currency_mismatch' };
    } else if (charge && charge.refundedMinor >= charge.amountMinor) {
      result = { status: 'failed', reason: 'already_refunded' };
    } else if (charge && req.amountMinor > charge.amountMinor - charge.refundedMinor) {
      result = { status: 'failed', reason: 'amount_exceeds_charge' };
    } else {
      // Partial refunds are allowed, several per charge, up to the charged amount.
      if (charge) charge.refundedMinor += req.amountMinor;
      this.refundReasons.set(req.transactionId, req.reason);
      result = { status: 'succeeded', refundId: `stub_re_${randomUUID()}` };
    }
    this.refunds.set(req.idempotencyKey, result);
    return result;
  }

  /** Stub-only: the charge as the gateway recorded it. */
  getCharge(transactionId: string) {
    return this.charges.get(transactionId);
  }

  /** Stub-only: the reason the gateway received with the latest refund of a charge. */
  getRefundReason(transactionId: string): string | undefined {
    return this.refundReasons.get(transactionId);
  }

  /** Stub-only: whether a charge has been refunded in full. */
  isRefunded(transactionId: string): boolean {
    const charge = this.charges.get(transactionId);
    return charge !== undefined && charge.refundedMinor >= charge.amountMinor;
  }

  /** Stub-only: how much of a charge has been refunded so far. */
  refundedAmount(transactionId: string): number {
    return this.charges.get(transactionId)?.refundedMinor ?? 0;
  }

  async charge(req: ChargeRequest): Promise<ChargeResult> {
    if (req.card.number === STUB_CARDS.declined) {
      return { status: 'declined', reason: 'card_declined' };
    }
    if (req.card.number === STUB_CARDS.insufficientFunds) {
      return { status: 'declined', reason: 'insufficient_funds' };
    }
    const transactionId = `stub_${randomUUID()}`;
    this.charges.set(transactionId, {
      amountMinor: req.amountMinor,
      currency: req.currency,
      cardNumber: req.card.number,
      refundedMinor: 0,
    });
    return { status: 'succeeded', transactionId };
  }
}

export function luhnValid(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let d = number.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

export function cardExpired(expMonth: number, expYear: number, now = new Date()): boolean {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  return expYear < y || (expYear === y && expMonth < m);
}
