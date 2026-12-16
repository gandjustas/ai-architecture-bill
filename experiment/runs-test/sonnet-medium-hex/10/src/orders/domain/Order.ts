import { validation } from '../../shared/domain/errors';
import { DeliveryAddress } from './Address';
import { Currency } from '../../shared/domain/currency';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: string;
  name: string;
  priceCents: number;
  currency: Currency;
  quantity: number;
  /** Units already returned (refunded and put back on the shelf). */
  returnedQuantity: number;
}

export interface Order {
  id: string;
  userId: string;
  status: OrderStatus;
  /** Sum of price x quantity before discount. */
  subtotalCents: number;
  discountCents: number;
  promoCode: string | null;
  /** Where the order is delivered; its region decides which staff may see and manage the order. */
  deliveryAddress: DeliveryAddress;
  region: string;
  /** Net money held: successful payments minus refunds; the order becomes 'paid' when paidCents >= totalCents. */
  paidCents: number;
  /** Money already returned through partial refunds (items returned without cancelling the order). */
  refundedCents: number;
  /** Amount to pay: subtotal minus discount. Payment, refund and the minimum-amount rule use it. */
  totalCents: number;
  /** All items of an order share this currency; payment and refund are made in it. */
  currency: Currency;
  items: OrderItem[];
  createdAt: Date;
  /** Set when the warehouse starts assembling the order; after that it can no longer be cancelled. */
  assemblyStartedAt: Date | null;
  cancelReason: string | null;
}

export interface CartItem { productId: string; quantity: number }

export function totalOf(items: OrderItem[]): number {
  return items.reduce((s, i) => s + i.priceCents * i.quantity, 0);
}

/**
 * Lifecycle: pending -> paid -> delivered; pending|paid -> cancelled.
 * Assembly is a flag orthogonal to payment: once assembly has started the order (paid or not) cannot be cancelled.
 */
export function canCancel(o: Pick<Order, 'status' | 'assemblyStartedAt'>): boolean {
  return (o.status === 'pending' || o.status === 'paid') && o.assemblyStartedAt === null;
}
export function canStartAssembly(o: Pick<Order, 'status' | 'assemblyStartedAt'>): boolean {
  return (o.status === 'pending' || o.status === 'paid') && o.assemblyStartedAt === null;
}
export function validateCancelReason(reason: unknown): string {
  if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 500) {
    throw validation('reason is required (1-500 characters)', 'reason_required');
  }
  return reason.trim();
}
export function canDeliver(o: Pick<Order, 'status'>): boolean {
  return o.status === 'paid';
}
export function canPay(o: Pick<Order, 'status'>): boolean {
  return o.status === 'pending';
}
