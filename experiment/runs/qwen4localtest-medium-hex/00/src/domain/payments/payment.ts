import { randomUUID } from 'crypto';
import { BadRequestError } from '../shared/errors';

/** Payment record of the "payments" bounded context. */

export type PaymentStatus = 'approved' | 'declined';

export interface Payment {
  id: string;
  orderId: string;
  amountCents: number;
  status: PaymentStatus;
  cardLast4: string;
  createdAt: Date;
}

export interface CreatePaymentInput {
  orderId: string;
  amountCents: number;
  cardNumber: string;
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
    status: approved ? 'approved' : 'declined',
    cardLast4: input.cardNumber.slice(-4),
    createdAt: new Date(),
  };
}

export function assertCardNumber(cardNumber: string): void {
  if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber)) {
    throw new BadRequestError('Card number must contain exactly 16 digits');
  }
}