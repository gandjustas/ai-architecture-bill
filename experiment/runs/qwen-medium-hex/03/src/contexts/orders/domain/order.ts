import { ConflictError, ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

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
  currency: Currency;
  status: OrderStatus;
  createdAt: Date;
}

export function singleCurrencyOf(currencies: Currency[]): Currency {
  const first = currencies[0];
  if (!first || currencies.some((currency) => currency !== first)) {
    throw new ValidationError('An order cannot mix products in different currencies');
  }
  return first;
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

export function markOrderDelivered(order: Order): Order {
  if (order.status !== 'paid') {
    throw new ConflictError('Only a paid order can be marked as delivered');
  }
  return { ...order, status: 'delivered' };
}

export function cancelOrder(order: Order): Order {
  if (order.status === 'delivered') {
    throw new ConflictError('A delivered order cannot be cancelled');
  }
  if (order.status === 'cancelled') {
    throw new ConflictError('Order is already cancelled');
  }
  return { ...order, status: 'cancelled' };
}
