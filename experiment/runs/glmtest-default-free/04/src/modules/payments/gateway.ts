import { randomUUID } from 'crypto';

/**
 * Card payment gateway stub.
 *
 * There is no real network call: the charge result is computed
 * deterministically from the card number so that both success and decline
 * paths can be tested:
 *   - card numbers ending with "0000" are always declined;
 *   - any other valid card number is always accepted.
 *
 * Successful charges are kept in an in-memory registry (standing in for the
 * gateway's own transaction store) so refunds can be validated:
 *   - refunds must be issued in the same currency as the original charge
 *     (otherwise declined with `currency_mismatch`);
 *   - refunds of transactions made with a card ending in "1111" are declined
 *     with `refund_not_allowed` (a "refund-restricted" test card);
 *   - unknown transaction ids and amounts larger than the original charge
 *     are declined as well.
 */
export interface CardInput {
  /** 13-19 digits, spaces are ignored. */
  cardNumber: string;
  /** MM/YY. */
  expiry: string;
  /** 3 digits. */
  cvv: string;
  holder?: string;
}

export interface ChargeResult {
  status: 'succeeded' | 'declined';
  transactionId?: string;
  failureReason?: string;
}

export interface RefundResult {
  status: 'succeeded' | 'declined';
  refundId?: string;
  failureReason?: string;
}

interface RegisteredTransaction {
  last4: string;
  amount: number;
  currency: string;
}

const transactions = new Map<string, RegisteredTransaction>();

/** Stands in for a real gateway SDK client. */
export const gateway = {
  charge(amount: number, card: CardInput, currency: string): ChargeResult {
    if (amount <= 0) {
      return { status: 'declined', failureReason: 'invalid_amount' };
    }
    const digits = card.cardNumber.replace(/\s+/g, '');
    if (digits.endsWith('0000')) {
      return { status: 'declined', failureReason: 'card_declined' };
    }
    const transactionId = `txn_${randomUUID()}`;
    transactions.set(transactionId, { last4: digits.slice(-4), amount, currency });
    return { status: 'succeeded', transactionId };
  },

  /** Refunds (part of) a previous successful charge, in the same currency. */
  refund(transactionId: string, amount: number, currency: string): RefundResult {
    const transaction = transactions.get(transactionId);
    if (!transaction) {
      return { status: 'declined', failureReason: 'unknown_transaction' };
    }
    if (currency !== transaction.currency) {
      return { status: 'declined', failureReason: 'currency_mismatch' };
    }
    if (amount > transaction.amount) {
      return { status: 'declined', failureReason: 'amount_too_large' };
    }
    if (transaction.last4 === '1111') {
      return { status: 'declined', failureReason: 'refund_not_allowed' };
    }
    return { status: 'succeeded', refundId: `ref_${randomUUID()}` };
  },
};
