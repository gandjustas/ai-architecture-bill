import { AppError } from '../../../shared/errors.js';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type PaymentMethod = 'card' | 'paypal';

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
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  refundReference: string | null;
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
  return {
    id, buyerId, status: 'pending', items, totalKopecks, createdAt,
    paymentMethod: null,
    paymentReference: null,
    refundReference: null,
  };
}

export function requirePendingOrder(order: Order): void {
  if (order.status !== 'pending') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
}

export function markPaid(order: Order, paymentMethod: PaymentMethod, paymentReference: string): Order {
  requirePendingOrder(order);
  return { ...order, status: 'paid', paymentMethod, paymentReference };
}

export function requireCancellableOrder(order: Order): void {
  if (order.status !== 'pending' && order.status !== 'paid') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
}

export function cancelOrder(order: Order, refundReference: string | null): Order {
  requireCancellableOrder(order);
  if ((order.status === 'paid') !== (refundReference !== null)) {
    throw new Error('A refund is required exactly when cancelling a paid order');
  }
  return { ...order, status: 'cancelled', refundReference };
}

export function markDelivered(order: Order): Order {
  if (order.status !== 'paid') {
    throw new AppError('CONFLICT', 'Only a paid order can be marked as delivered');
  }
  return { ...order, status: 'delivered' };
}
