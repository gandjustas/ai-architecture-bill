import { randomUUID } from 'crypto';

/**
 * Payment gateway stub.
 *
 * There is no real network call: the charge result is computed
 * deterministically from the card number so that both success and decline
 * paths can be tested:
 *   - card numbers ending with "0000" are always declined;
 *   - any other valid card number is always accepted.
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

/** Stands in for a real gateway SDK client. */
export const gateway = {
  charge(amountKopecks: number, card: CardInput): ChargeResult {
    if (amountKopecks <= 0) {
      return { status: 'declined', failureReason: 'invalid_amount' };
    }
    const digits = card.cardNumber.replace(/\s+/g, '');
    if (digits.endsWith('0000')) {
      return { status: 'declined', failureReason: 'card_declined' };
    }
    return { status: 'succeeded', transactionId: `txn_${randomUUID()}` };
  },
};
