import { ValidationError } from '../shared/errors';
import { Currency, isCurrency } from '../shared/currency';
import { PaymentMethod } from './payment';

export type RefundStatus = 'pending' | 'succeeded' | 'failed';

/** A returned position of the order — identifies what was sent back to stock. */
export interface ReturnedPosition {
  readonly orderItemId: string;
  readonly productId: string;
  readonly quantity: number;
}

export interface Refund {
  readonly id: string;
  readonly orderId: string;
  /** Shared id of every refund record created by the same refund operation. */
  readonly groupId: string;
  readonly paymentId: string;
  /** Refunded via the same provider the order was paid with. */
  readonly method: PaymentMethod;
  /** Amount in minor units (kopecks/cents). */
  readonly amountKopecks: number;
  /** Currency of the refund — the order's currency. */
  readonly currency: Currency;
  /** Reason provided by whoever refunded the order. */
  readonly reason: string;
  /** Positions returned to stock together with this refund's operation. */
  readonly returnedItems: readonly ReturnedPosition[];
  readonly status: RefundStatus;
  readonly transactionId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function createRefund(input: {
  id: string;
  orderId: string;
  groupId: string;
  paymentId: string;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  reason: string;
  returnedItems?: readonly ReturnedPosition[];
  createdAt?: Date;
}): Refund {
  if (!input.id) throw new ValidationError('Refund id is required');
  if (!input.orderId) throw new ValidationError('Refund orderId is required');
  if (!input.groupId) throw new ValidationError('Refund groupId is required');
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
  const returnedItems = (input.returnedItems ?? []).map((item) => {
    if (!item.orderItemId || !item.productId) {
      throw new ValidationError('Returned position must identify the order item and product');
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Returned position quantity must be a positive integer');
    }
    return { orderItemId: item.orderItemId, productId: item.productId, quantity: item.quantity };
  });
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    orderId: input.orderId,
    groupId: input.groupId,
    paymentId: input.paymentId,
    method: input.method,
    amountKopecks: input.amountKopecks,
    currency: input.currency,
    reason: input.reason.trim(),
    returnedItems,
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
