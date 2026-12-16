import { Currency } from '../../../shared/currency';
import { ValidationError } from '../../../shared/errors';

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
