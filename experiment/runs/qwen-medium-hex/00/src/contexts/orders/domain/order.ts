import { ConflictError, ValidationError } from '../../../shared/domain/errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'cancelled';

export interface OrderItem {
  productId: string;
  productName: string;
  priceKopecks: number;
  quantity: number;
}

export interface Order {
  id: string;
  userId: string;
  items: OrderItem[];
  totalKopecks: number;
  status: OrderStatus;
  createdAt: Date;
}

export function totalOf(items: OrderItem[]): number {
  return items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0);
}

export function assertValidOrderItems(items: OrderItem[]): void {
  if (items.length === 0) {
    throw new ValidationError('Order must contain at least one item');
  }
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    if (!Number.isSafeInteger(item.priceKopecks) || item.priceKopecks < 0) {
      throw new ValidationError('Price must be a non-negative integer amount of kopecks');
    }
  }
}

export function markOrderPaid(order: Order): Order {
  if (order.status !== 'pending_payment') {
    throw new ConflictError(`Cannot pay an order in status "${order.status}"`);
  }
  return { ...order, status: 'paid' };
}

export function cancelOrder(order: Order): Order {
  if (order.status !== 'pending_payment') {
    throw new ConflictError('Only an unpaid order can be cancelled');
  }
  return { ...order, status: 'cancelled' };
}
