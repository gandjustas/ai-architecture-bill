import { AppError } from '../../../shared/errors.js';
import type { Currency } from '../../../shared/money.js';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';
export type PaymentMethod = 'card' | 'paypal';

const minimumPaymentMinor: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200,
};

export interface CartItem {
  productId: string;
  quantity: number;
}

export interface OrderItem extends CartItem {
  name: string;
  unitPriceMinor: number;
  currency: Currency;
}

export interface Order {
  id: string;
  buyerId: string;
  status: OrderStatus;
  assemblyStarted: boolean;
  items: OrderItem[];
  totalMinor: number;
  currency: Currency;
  createdAt: Date;
  paymentMethod: PaymentMethod | null;
  paymentReference: string | null;
  refundReference: string | null;
  cancellationReason: string | null;
}

export function requireCartItems(items: readonly CartItem[]): void {
  if (items.length === 0) {
    throw new AppError('CONFLICT', 'Cart is empty');
  }
}

export function placeOrder(id: string, buyerId: string, items: OrderItem[], createdAt: Date): Order {
  requireCartItems(items);
  const currency = items[0].currency;
  let totalMinor = 0;
  for (const item of items) {
    if (item.currency !== currency) {
      throw new AppError('CONFLICT', 'All items in an order must use the same currency');
    }
    totalMinor += item.unitPriceMinor * item.quantity;
  }
  if (!Number.isSafeInteger(totalMinor)) {
    throw new AppError('INVALID_INPUT', 'Order total exceeds the supported range');
  }
  return {
    id, buyerId, status: 'pending', items, totalMinor, currency, createdAt,
    assemblyStarted: false,
    paymentMethod: null,
    paymentReference: null,
    refundReference: null,
    cancellationReason: null,
  };
}

export function requirePayableOrder(order: Order): void {
  if (order.status !== 'pending') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
  const minimum = minimumPaymentMinor[order.currency];
  if (order.totalMinor < minimum) {
    throw new AppError('CONFLICT', `Minimum order total for payment is ${minimum / 100} ${order.currency}`);
  }
}

export function markPaid(order: Order, paymentMethod: PaymentMethod, paymentReference: string): Order {
  requirePayableOrder(order);
  return { ...order, status: 'paid', paymentMethod, paymentReference };
}

function requireActiveOrder(order: Order): void {
  if (order.status !== 'pending' && order.status !== 'paid') {
    throw new AppError('CONFLICT', `Order is already ${order.status}`);
  }
}

export function markAssemblyStarted(order: Order): Order {
  requireActiveOrder(order);
  return { ...order, assemblyStarted: true };
}

export function requireCancellableOrder(order: Order): void {
  requireActiveOrder(order);
  if (order.assemblyStarted) {
    throw new AppError('CONFLICT', 'Order assembly has already started');
  }
}

export function parseCancellationReason(input: unknown): string {
  const reason = typeof input === 'string' ? input.trim() : '';
  if (reason.length === 0 || reason.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Provide a non-empty cancellation reason');
  }
  return reason;
}

export function cancelOrder(order: Order, reason: string, refundReference: string | null): Order {
  requireCancellableOrder(order);
  if ((order.status === 'paid') !== (refundReference !== null)) {
    throw new Error('A refund is required exactly when cancelling a paid order');
  }
  return { ...order, status: 'cancelled', cancellationReason: reason, refundReference };
}

export function markDelivered(order: Order): Order {
  if (order.status !== 'paid') {
    throw new AppError('CONFLICT', 'Only a paid order can be marked as delivered');
  }
  return { ...order, status: 'delivered', assemblyStarted: true };
}
