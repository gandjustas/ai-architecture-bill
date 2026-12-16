import { Currency } from '../../../shared/currency';
import { ConflictError, ValidationError } from '../../../shared/errors';

export type PaymentStatus = 'succeeded' | 'declined';

export type PaymentMethod = 'card' | 'paypal';

export interface Payment {
  id: string;
  orderId: string;
  method: PaymentMethod;
  /** Reference issued by the provider (card transaction id or PayPal payment id); empty for declined payments. */
  providerRef: string;
  amountKopecks: number;
  currency: Currency;
  status: PaymentStatus;
  createdAt: Date;
}

export function parsePaymentMethod(method: unknown): PaymentMethod {
  if (method === 'card' || method === 'paypal') {
    return method;
  }
  throw new ValidationError('method must be card or paypal');
}

export function validateCardNumber(cardNumber: unknown): asserts cardNumber is string {
  if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber)) {
    throw new ValidationError('cardNumber must be a 16-digit string');
  }
}

export function validatePayerId(payerId: unknown): asserts payerId is string {
  if (typeof payerId !== 'string' || payerId.trim().length === 0) {
    throw new ValidationError('payerId is required for paypal payment');
  }
}

/** null means "pay the whole remaining amount". */
export function parsePaymentAmount(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new ValidationError('amountKopecks must be a positive integer');
  }
  return value;
}

/** Minimum payable total in minor units: 100 RUB, 2 USD, 2 EUR. */
const MIN_PAYABLE_AMOUNT: Record<Currency, number> = {
  RUB: 10000,
  USD: 200,
  EUR: 200,
};

export function assertPayableAmount(amountKopecks: number, currency: Currency): void {
  const min = MIN_PAYABLE_AMOUNT[currency];
  if (amountKopecks < min) {
    throw new ConflictError(
      `order total ${amountKopecks} is below the minimum payable amount ${min} ${currency} minor units`,
    );
  }
}
