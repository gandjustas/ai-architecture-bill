import { ValidationError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/currency.js';

export const PAYMENT_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_METHODS = ['card', 'paypal'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export interface Payment {
  id: string;
  orderId: string;
  /** Amount charged in minor units (kopecks). */
  amountKopecks: number;
  /** Currency the payment is charged in — the order's currency. */
  currency: Currency;
  method: PaymentMethod;
  status: PaymentStatus;
  /** Last 4 digits of the card used (display only; null for PayPal). */
  cardLast4: string | null;
  /** Reference returned by the payment gateway (e.g. card charge id, PayPal capture id). */
  providerRef: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function assertValidPaymentMethod(method: unknown): asserts method is PaymentMethod {
  if (typeof method !== 'string' || !PAYMENT_METHODS.includes(method as PaymentMethod)) {
    throw new ValidationError(`payment method must be one of: ${PAYMENT_METHODS.join(', ')}`);
  }
}
