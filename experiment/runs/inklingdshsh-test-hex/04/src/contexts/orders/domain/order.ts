import { ValidationError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/currency.js';

export const ORDER_STATUSES = ['pending_payment', 'paid', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const INITIAL_ORDER_STATUS: OrderStatus = 'pending_payment';

export interface OrderItem {
  id: string;
  orderId: string;
  productId: string;
  quantity: number;
  /** Unit price snapshot in kopecks at the time of the order. */
  priceKopecks: number;
}

export interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  /** Total in kopecks (sum of items, or sum of item snapshot prices). */
  totalKopecks: number;
  /** Currency the order (and its payment/refund) is expressed in. All items
   *  in the order share this currency. */
  currency: Currency;
  items: OrderItem[];
  createdAt: Date;
  paidAt: Date | null;
  deliveredAt: Date | null;
  cancelledAt: Date | null;
}

export function assertValidQuantity(quantity: unknown): asserts quantity is number {
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
    throw new ValidationError('quantity must be a positive integer');
  }
}
