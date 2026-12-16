import { ValidationError } from '../shared/errors';

export type PaymentStatus = 'pending' | 'succeeded' | 'failed';

export interface Payment {
  readonly id: string;
  readonly orderId: string;
  /** Amount in kopecks. */
  readonly amountKopecks: number;
  readonly status: PaymentStatus;
  readonly transactionId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function createPayment(input: {
  id: string;
  orderId: string;
  amountKopecks: number;
  createdAt?: Date;
}): Payment {
  if (!input.id) throw new ValidationError('Payment id is required');
  if (!input.orderId) throw new ValidationError('Payment orderId is required');
  if (!Number.isInteger(input.amountKopecks) || input.amountKopecks < 0) {
    throw new ValidationError('Payment amount must be a non-negative integer (kopecks)');
  }
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    orderId: input.orderId,
    amountKopecks: input.amountKopecks,
    status: 'pending',
    transactionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function markPaymentSucceeded(payment: Payment, transactionId: string): Payment {
  if (payment.status === 'succeeded') return payment;
  return { ...payment, status: 'succeeded', transactionId, updatedAt: new Date() };
}

export function markPaymentFailed(payment: Payment): Payment {
  if (payment.status === 'succeeded') return payment;
  return { ...payment, status: 'failed', updatedAt: new Date() };
}
