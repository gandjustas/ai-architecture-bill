import type { Currency } from '../shared/currency';
import { AppError } from '../shared/errors';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
export type CartItem = { productId: string; quantity: number };
export type OrderItem = CartItem & { name: string; unitPriceMinorUnits: number };
export type Order = {
  id: string;
  customerId: string;
  status: OrderStatus;
  items: OrderItem[];
  totalMinorUnits: number;
  currency: Currency;
  createdAt: Date;
};

export function validateQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 2_147_483_647) {
    throw new AppError('INVALID_INPUT', 'Quantity must be a non-negative integer up to 2147483647');
  }
}

export function orderTotal(items: OrderItem[]): number {
  const total = items.reduce((sum, item) => sum + item.unitPriceMinorUnits * item.quantity, 0);
  if (!Number.isSafeInteger(total)) {
    throw new AppError('INVALID_INPUT', 'Order total exceeds the supported amount');
  }
  return total;
}

const allowedTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  pending_payment: ['paid', 'cancelled'],
  paid: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export function changeStatus(order: Order, status: OrderStatus): Order {
  if (!allowedTransitions[order.status].includes(status)) {
    throw new AppError('ORDER_STATE', `Cannot change order status from ${order.status} to ${status}`);
  }
  return { ...order, status };
}
