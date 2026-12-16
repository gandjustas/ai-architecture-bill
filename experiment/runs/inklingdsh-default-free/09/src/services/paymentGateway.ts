import crypto from 'crypto';
import { CURRENCIES, Currency } from '../types';

export interface PaymentRequest {
  cardNumber: string;
  expMonth: string;
  expYear: string;
  cvv: string;
  amountKopecks: number;
  /** Currency of the amount — RUB | USD | EUR (default RUB). */
  currency?: Currency;
}

export interface PaymentResult {
  success: boolean;
  /** Present on success — opaque id from the (stub) gateway. */
  transactionId?: string;
  /** Present on failure — machine-readable reason. */
  error?: string;
}

export interface RefundRequest {
  transactionId: string;
  amountKopecks: number;
  /** Currency of the refund amount — RUB | USD | EUR (default RUB). */
  currency?: Currency;
}

export interface RefundResult {
  success: boolean;
  /** Present on success — opaque id of the (stub) refund transaction. */
  transactionId?: string;
  /** Present on failure — machine-readable reason. */
  error?: string;
}

function checkCurrency(currency: unknown): string | null {
  if (currency === undefined || currency === null || currency === '') return null;
  const raw = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  return (CURRENCIES as readonly string[]).includes(raw) ? null : 'invalid_currency';
}

/**
 * Stub payment gateway. NOT a real PSP.
 *
 * Rules used by the stub (deterministic, so it can be tested):
 *  - cardNumber must be 16 digits or 15 digits (Amex), all digits
 *  - cardNumber must pass a Luhn check
 *  - expiry must be in the future
 *  - CVV must be 3 or 4 digits
 *  - amountKopecks must be > 0
 *  - cardNumber 4000000000000002 always declines ("card declined")
 *  - all other valid cards always succeed
 */
export async function chargeCard(input: PaymentRequest): Promise<PaymentResult> {
  const digits = input.cardNumber.replace(/[\s-]/g, '');

  const currencyError = checkCurrency(input.currency);
  if (currencyError) {
    return { success: false, error: currencyError };
  }
  if (digits.length < 15 || digits.length > 16 || !/^\d+$/.test(digits)) {
    return { success: false, error: 'invalid_card_number' };
  }
  if (!luhnValid(digits)) {
    return { success: false, error: 'invalid_card_number' };
  }
  if (!/^\d{2}$/.test(input.expMonth) || !/^\d{2}$/.test(input.expYear)) {
    return { success: false, error: 'invalid_expiry' };
  }
  const month = Number(input.expMonth);
  if (month < 1 || month > 12) {
    return { success: false, error: 'invalid_expiry' };
  }
  const year = Number(input.expYear) + 2000;
  const now = new Date();
  const expiryEnd = new Date(year, month, 0, 23, 59, 59, 999); // last day of month
  if (expiryEnd < now) {
    return { success: false, error: 'card_expired' };
  }
  if (!/^\d{3,4}$/.test(input.cvv)) {
    return { success: false, error: 'invalid_cvv' };
  }
  if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
    return { success: false, error: 'invalid_amount' };
  }

  // Deterministic "declined" test card.
  if (digits === '4000000000000002') {
    return { success: false, error: 'card_declined' };
  }

  return {
    success: true,
    transactionId: `txn_${crypto.randomUUID()}`,
  };
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * Card refund — deterministic stub.
 *  - transactionId must be a well-formed id ("txn_..."), amount must be > 0
 *  - any transaction id containing "decline" always fails ("refund_declined")
 *  - otherwise the refund succeeds with a new "txn_refund_..." id
 */
export async function refundCard(input: RefundRequest): Promise<RefundResult> {
  const currencyError = checkCurrency(input.currency);
  if (currencyError) {
    return { success: false, error: currencyError };
  }
  const transactionId = typeof input.transactionId === 'string' ? input.transactionId.trim() : '';
  if (!/^txn_[A-Za-z0-9_-]+$/.test(transactionId)) {
    return { success: false, error: 'unknown_transaction' };
  }
  if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
    return { success: false, error: 'invalid_amount' };
  }

  if (transactionId.toLowerCase().includes('decline')) {
    return { success: false, error: 'refund_declined' };
  }

  return { success: true, transactionId: `txn_refund_${crypto.randomUUID()}` };
}
