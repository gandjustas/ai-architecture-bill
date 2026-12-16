import { ValidationError } from '../../../shared/errors';

export type PaymentStatus = 'succeeded' | 'declined';

export interface Payment {
  id: string;
  orderId: string;
  amountKopecks: number;
  status: PaymentStatus;
  createdAt: Date;
}

export function validateCardNumber(cardNumber: unknown): asserts cardNumber is string {
  if (typeof cardNumber !== 'string' || !/^\d{16}$/.test(cardNumber)) {
    throw new ValidationError('cardNumber must be a 16-digit string');
  }
}
