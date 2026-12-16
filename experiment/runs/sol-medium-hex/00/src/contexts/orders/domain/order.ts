import { AppError } from '../../../shared/errors.js';

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface OrderItem extends CartItem {
  name: string;
  unitPriceKopecks: number;
}

export interface Order {
  id: string;
  buyerId: string;
  status: OrderStatus;
  items: OrderItem[];
  totalKopecks: number;
  createdAt: Date;
  paymentReference: string | null;
}

export function requireCartItems(items: readonly CartItem[]): void {
  if (items.length === 0) {
    throw new AppError('CONFLICT', 'Cart is empty');
  }
}

export function placeOrder(id: string, buyerId: string, items: OrderItem[], createdAt: Date): Order {
  requireCartItems(items);
  const totalKopecks = items.reduce((total, item) => total + item.unitPriceKopecks * item.quantity, 0);
  if (!Number.isSafeInteger(totalKopecks)) {
    throw new AppError('INVALID_INPUT', 'Order total exceeds the supported range');
  }
  return { id, buyerId, status: 'pending', items, totalKopecks, createdAt, paymentReference: null };
}

export function requirePendingOrder(order: Order): void {
  if (order.status !== 'pending') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
}

export function markPaid(order: Order, paymentReference: string): Order {
  requirePendingOrder(order);
  return { ...order, status: 'paid', paymentReference };
}

export function cancelOrder(order: Order): Order {
  requirePendingOrder(order);
  return { ...order, status: 'cancelled' };
}
