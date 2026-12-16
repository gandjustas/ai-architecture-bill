import { ConflictError, NotFoundError, ValidationError } from '../shared/errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  readonly id: string;
  readonly orderId: string;
  readonly productId: string;
  readonly productName: string;
  /** Unit price in kopecks, captured at order time. */
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

export interface Order {
  readonly id: string;
  readonly userId: string;
  readonly status: OrderStatus;
  /** Total price in kopecks. */
  readonly totalKopecks: number;
  readonly items: readonly OrderItem[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function calculateTotal(items: readonly { unitPriceKopecks: number; quantity: number }[]): number {
  return items.reduce((sum, item) => sum + item.unitPriceKopecks * item.quantity, 0);
}

/**
 * Creates a new order in `pending_payment` status.
 * Items must already carry their own id / orderId (ids are assigned by the caller).
 */
export function createOrder(input: {
  id: string;
  userId: string;
  items: readonly OrderItem[];
  createdAt?: Date;
}): Order {
  if (!input.id) throw new ValidationError('Order id is required');
  if (!input.userId) throw new ValidationError('Order userId is required');
  if (input.items.length === 0) throw new ValidationError('Order must contain at least one item');
  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Order item quantity must be a positive integer');
    }
    if (!Number.isInteger(item.unitPriceKopecks) || item.unitPriceKopecks < 0) {
      throw new ValidationError('Order item unit price must be a non-negative integer (kopecks)');
    }
    if (item.orderId !== input.id) {
      throw new ValidationError('Order item orderId must match the order id');
    }
  }
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    userId: input.userId,
    status: 'pending_payment',
    totalKopecks: calculateTotal(input.items),
    items: [...input.items],
    createdAt: now,
    updatedAt: now,
  };
}

export function markOrderPaid(order: Order): Order {
  if (order.status === 'paid') throw new ConflictError('Order is already paid');
  if (order.status === 'delivered') throw new ConflictError('Order is already delivered');
  if (order.status === 'cancelled') throw new ConflictError('Cannot pay a cancelled order');
  return { ...order, status: 'paid', updatedAt: new Date() };
}

export function markOrderDelivered(order: Order): Order {
  if (order.status === 'delivered') throw new ConflictError('Order is already delivered');
  if (order.status === 'cancelled') throw new ConflictError('Cannot deliver a cancelled order');
  if (order.status !== 'paid') throw new ConflictError('Order must be paid before it can be delivered');
  return { ...order, status: 'delivered', updatedAt: new Date() };
}

export function cancelOrder(order: Order): Order {
  if (order.status === 'delivered') throw new ConflictError('Cannot cancel a delivered order');
  if (order.status === 'cancelled') throw new ConflictError('Order is already cancelled');
  // pending_payment and paid orders may be cancelled (paid → refund)
  return { ...order, status: 'cancelled', updatedAt: new Date() };
}

export function mustFindOrder(order: Order | null): Order {
  if (!order) throw new NotFoundError('Order');
  return order;
}
