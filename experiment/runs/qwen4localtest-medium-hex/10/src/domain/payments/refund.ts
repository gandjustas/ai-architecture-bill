import { randomUUID } from 'crypto';
import { Currency } from '../shared/currency';
import { PaymentMethod } from './payment';

/** Refund of a paid order, created when the order is cancelled or when
 * staff refunds selected order items without cancelling the order. */

/** One position returned within a partial refund. */
export interface RefundItem {
  productId: string;
  quantity: number;
}

export interface Refund {
  id: string;
  paymentId: string;
  orderId: string;
  amountCents: number;
  /** Currency of the order; the refund is performed in it. */
  currency: Currency;
  /** Provider that performed the refund (same as the payment method). */
  method: PaymentMethod;
  /** Cancellation reason provided by the person who cancels the order. */
  reason: string;
  /**
   * Order positions returned by this refund. Empty for whole-order refunds
   * (order cancellation). When one refund operation is distributed across
   * several provider refunds, the items are recorded on the first record.
   */
  items: RefundItem[];
  createdAt: Date;
}

export interface CreateRefundInput {
  paymentId: string;
  orderId: string;
  amountCents: number;
  currency: Currency;
  method: PaymentMethod;
  reason: string;
  items?: RefundItem[];
}

export function createRefund(input: CreateRefundInput, id: string = randomUUID()): Refund {
  return {
    id,
    paymentId: input.paymentId,
    orderId: input.orderId,
    amountCents: input.amountCents,
    currency: input.currency,
    method: input.method,
    reason: input.reason,
    items: input.items ?? [],
    createdAt: new Date(),
  };
}