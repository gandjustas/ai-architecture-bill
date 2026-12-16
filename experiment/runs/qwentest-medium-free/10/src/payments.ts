import { randomUUID } from 'node:crypto';
import type { Currency } from './validation';

export interface ChargeResult {
  ok: boolean;
  transactionId?: string;
  currency?: Currency;
  declineReason?: string;
}

// Stub gateway: every card succeeds except the designated "declined" test card.
// Amounts are in minor units (kopecks/cents) of the given currency.
export async function chargeCard(
  cardNumber: string,
  amountKopecks: number,
  currency: Currency
): Promise<ChargeResult> {
  if (amountKopecks <= 0) {
    return { ok: false, declineReason: 'invalid_amount' };
  }
  if (cardNumber === '4000000000000002') {
    return { ok: false, declineReason: 'card_declined' };
  }
  return { ok: true, transactionId: `txn_${randomUUID()}`, currency };
}

export interface RefundResult {
  ok: boolean;
  refundId?: string;
  currency?: Currency;
  reason?: string;
  failureReason?: string;
}

export async function refundCard(
  transactionId: string,
  amountKopecks: number,
  currency: Currency,
  reason: string
): Promise<RefundResult> {
  if (!transactionId.startsWith('txn_') || amountKopecks <= 0) {
    return { ok: false, failureReason: 'transaction_not_found' };
  }
  return { ok: true, refundId: `re_${randomUUID()}`, currency, reason };
}