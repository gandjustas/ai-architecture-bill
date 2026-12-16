import { ValidationError } from '../../../shared/errors';
import { Currency } from '../../../shared/money';
import { PaymentMethod } from './payment';

export type RefundStatus = 'succeeded' | 'failed';

export interface RefundItem {
  productId: string;
  quantity: number;
}

/** A refund of successful payments, made through the same providers and in the same currency. */
export interface Refund {
  id: string;
  /** Groups the records of one refund operation (an amount may be split across payments). */
  operationId: string;
  orderId: string;
  paymentId: string;
  method: PaymentMethod;
  status: RefundStatus;
  /** Amount in minor units of the refund currency (the payment currency). */
  amountMinorUnits: number;
  currency: Currency;
  /** Gateway's external reference for the refund operation. */
  reference: string | null;
  failureReason: string | null;
  /** Why the money is being returned (cancellation or manual refund). */
  reason: string | null;
  /**
   * Goods returned by this refund. Null for whole-order refunds triggered by
   * a cancellation; an explicit item list for partial item refunds.
   */
  items: RefundItem[] | null;
  createdAt: Date;
}

/**
 * Validates and normalizes the items of a partial refund request: merges
 * duplicated product lines, requires positive integer quantities.
 */
export function validateRefundItems(raw: unknown): RefundItem[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ValidationError('items must be a non-empty array of {productId, quantity}');
  }
  const quantities = new Map<string, number>();
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new ValidationError('each refund item must be an object with productId and quantity');
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.productId !== 'string' || record.productId.trim().length === 0) {
      throw new ValidationError('refund item productId is required');
    }
    if (typeof record.quantity !== 'number' || !Number.isInteger(record.quantity) || record.quantity < 1) {
      throw new ValidationError('refund item quantity must be a positive integer');
    }
    const productId = record.productId.trim();
    quantities.set(productId, (quantities.get(productId) ?? 0) + record.quantity);
  }
  return [...quantities.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

/**
 * Money to return for the refunded lines: their subtotal minus the order
 * discount allocated proportionally to the refunded share of the order.
 * Refunding every item yields exactly the discounted order total.
 */
export function computeRefundAmount(
  refundedSubtotalMinorUnits: number,
  orderSubtotalMinorUnits: number,
  orderDiscountMinorUnits: number,
): number {
  if (orderSubtotalMinorUnits <= 0) {
    return refundedSubtotalMinorUnits;
  }
  const discountShare = Math.round(
    (orderDiscountMinorUnits * refundedSubtotalMinorUnits) / orderSubtotalMinorUnits,
  );
  return refundedSubtotalMinorUnits - discountShare;
}

export interface PaymentShare {
  paymentId: string;
  amountMinorUnits: number;
}

/**
 * Splits a refund across payments in chronological order: each payment
 * returns as much as its remaining (not yet refunded) amount allows.
 */
export function distributeRefund(
  amountMinorUnits: number,
  capacity: ReadonlyArray<{ paymentId: string; remainingMinorUnits: number }>,
): PaymentShare[] {
  const shares: PaymentShare[] = [];
  let left = amountMinorUnits;
  for (const entry of capacity) {
    if (left <= 0) {
      break;
    }
    const take = Math.min(entry.remainingMinorUnits, left);
    if (take > 0) {
      shares.push({ paymentId: entry.paymentId, amountMinorUnits: take });
      left -= take;
    }
  }
  return shares;
}
