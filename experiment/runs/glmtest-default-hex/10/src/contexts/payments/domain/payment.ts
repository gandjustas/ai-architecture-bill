import { ValidationError } from '../../../shared/errors';
import { Currency, validateCurrency } from '../../../shared/money';

export type PaymentMethod = 'card' | 'paypal';

export type PaymentStatus = 'succeeded' | 'failed';

export interface Payment {
  id: string;
  orderId: string;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Amount in minor units of the payment currency (the order currency). */
  amountMinorUnits: number;
  currency: Currency;
  /** Gateway's external reference: card transaction id or PayPal capture id. */
  transactionId: string | null;
  failureReason: string | null;
  createdAt: Date;
}

export function validatePaymentMethod(raw: unknown): PaymentMethod {
  if (raw === 'card' || raw === 'paypal') {
    return raw;
  }
  throw new ValidationError("method must be either 'card' or 'paypal'");
}

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (double) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export function validateCardNumber(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('card number is required');
  }
  const digits = raw.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) {
    throw new ValidationError('card number must contain 12-19 digits');
  }
  if (!luhnValid(digits)) {
    throw new ValidationError('card number is invalid');
  }
  return digits;
}

export function validatePaypalAccount(raw: unknown): string {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('paypalAccount is required');
  }
  const account = raw.trim().toLowerCase();
  if (account.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(account)) {
    throw new ValidationError('paypalAccount must be a valid email address');
  }
  return account;
}

/**
 * Minimum chargeable amount per currency: an order may not be paid when its
 * total is below 100 RUB / 2 USD / 2 EUR.
 */
export const MIN_CHARGE_MINOR_UNITS: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

/** Renders minor units as a decimal major-unit string, e.g. 10000 -> "100.00". */
export function formatAmount(amountMinorUnits: number): string {
  return (amountMinorUnits / 100).toFixed(2);
}

/** Business rule: a pending order below the minimum charge amount cannot be paid. */
export function validateChargeableAmount(amountMinorUnits: number, currency: Currency): void {
  if (!Number.isInteger(amountMinorUnits) || amountMinorUnits < 0) {
    throw new ValidationError('amount must be a non-negative integer');
  }
  validateCurrency(currency);
  const minimum = MIN_CHARGE_MINOR_UNITS[currency];
  if (amountMinorUnits < minimum) {
    throw new ValidationError(
      `order total ${formatAmount(amountMinorUnits)} ${currency} is below the minimum charge amount of ${formatAmount(minimum)} ${currency}`,
    );
  }
}

/** A single payment part must be a positive integer amount. */
export function validatePositiveAmount(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new ValidationError('amountMinorUnits must be a positive integer');
  }
  return raw;
}
