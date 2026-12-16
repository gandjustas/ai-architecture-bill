import { ValidationError } from '../shared/errors';
import { Currency, isCurrency } from '../shared/currency';
import { PaymentMethod } from './payment';

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

export interface Refund {
  readonly id: string;
  readonly orderId: string;
  readonly paymentId: string;
  /** Refunded via the same provider the order was paid with. */
  readonly method: PaymentMethod;
  /** Amount in minor units (kopecks/cents). */
  readonly amountKopecks: number;
  /** Currency of the refund — the order's currency. */
  readonly currency: Currency;
  /** Reason provided by whoever cancelled the order. */
  readonly reason: string;
  readonly status: RefundStatus;
  readonly transactionId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function createRefund(input: {
  id: string;
  orderId: string;
  paymentId: string;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  reason: string;
  createdAt?: Date;
}): Refund {
  if (!input.id) throw new ValidationError('Refund id is required');
  if (!input.orderId) throw new ValidationError('Refund orderId is required');
  if (!input.paymentId) throw new ValidationError('Refund paymentId is required');
  if (input.method !== 'card' && input.method !== 'paypal') {
    throw new ValidationError(`Unsupported refund method: ${input.method}`);
  }
  if (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0) {
    throw new ValidationError('Refund amount must be a positive integer (kopecks)');
  }
  if (!isCurrency(input.currency)) {
    throw new ValidationError(`Unsupported currency: ${input.currency}`);
  }
  if (!input.reason || input.reason.trim().length === 0) {
    throw new ValidationError('Refund reason is required');
  }
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    orderId: input.orderId,
    paymentId: input.paymentId,
    method: input.method,
    amountKopecks: input.amountKopecks,
    currency: input.currency,
    reason: input.reason.trim(),
    status: 'pending',
    transactionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

export function markRefundSucceeded(refund: Refund, transactionId: string): Refund {
  if (refund.status === 'succeeded') return refund;
  return { ...refund, status: 'succeeded', transactionId, updatedAt: new Date() };
}

export function markRefundFailed(refund: Refund): Refund {
  if (refund.status === 'succeeded') return refund;
  return { ...refund, status: 'failed', updatedAt: new Date() };
}
