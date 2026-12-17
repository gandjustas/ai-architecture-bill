import { randomUUID } from 'crypto';
import { BadRequestError } from '../shared/errors';
import { Currency } from '../shared/currency';

/** Payment record of the "payments" bounded context. */

export type PaymentStatus = 'approved' | 'declined';

/** Payment methods supported by the shop. */
export type PaymentMethod = 'card' | 'paypal';

export interface Payment {
  id: string;
  orderId: string;
  amountCents: number;
  /** Currency of the order; the payment is performed in it. */
  currency: Currency;
  status: PaymentStatus;
  method: PaymentMethod;
  /** Last 4 digits of the card (card) or payer email (paypal). */
  details: string;
  createdAt: Date;
}

export interface CreatePaymentInput {
  orderId: string;
  amountCents: number;
  currency: Currency;
  method: PaymentMethod;
  details: string;
}

export function createPayment(
  input: CreatePaymentInput,
  approved: boolean,
  id: string = randomUUID(),
): Payment {
  return {
    id,
    orderId: input.orderId,
    amountCents: input.amountCents,
    currency: input.currency,
    status: approved ? 'approved' : 'declined',
    method: input.method,
    details: input.details,
    createdAt: new Date(),
  };
}

export function assertCardNumber(cardNumber: string): void {
  if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber)) {
    throw new BadRequestError('Card number must contain exactly 16 digits');
  }
}

const PAYER_EMAIL_RE = /^\S+@\S+\.\S+$/;

export function assertPayerEmail(payerEmail: string): void {
  if (typeof payerEmail !== 'string' || !PAYER_EMAIL_RE.test(payerEmail)) {
    throw new BadRequestError('PayPal payer email is invalid');
  }
}