import { Actor, Role } from '../../../shared/actor';
import { Currency } from '../../../shared/currency';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors';
import { CartItem } from './cart';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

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
  /** Total after discount; payment, refund and the minimum-amount rule use this value. */
  totalKopecks: number;
  discountKopecks: number;
  promoCode: string | null;
  currency: Currency;
  status: OrderStatus;
  assemblyStarted: boolean;
  createdAt: Date;
}

export interface ProductSnapshot {
  id: string;
  name: string;
  priceKopecks: number;
  currency: Currency;
}

export function orderCurrency(products: ProductSnapshot[]): Currency {
  const currencies = new Set(products.map((p) => p.currency));
  if (currencies.size > 1) {
    throw new ValidationError('cannot mix products in different currencies in one order');
  }
  return products[0].currency;
}

export function buildOrderItems(cart: CartItem[], products: ProductSnapshot[]): OrderItem[] {
  if (cart.length === 0) {
    throw new ValidationError('cart is empty');
  }
  const byId = new Map(products.map((p) => [p.id, p]));
  return cart.map((item) => {
    const product = byId.get(item.productId);
    if (!product) {
      throw new ValidationError(`product ${item.productId} is no longer available`);
    }
    return {
      productId: product.id,
      productName: product.name,
      priceKopecks: product.priceKopecks,
      quantity: item.quantity,
    };
  });
}

export function orderTotal(items: OrderItem[]): number {
  return items.reduce((sum, item) => sum + item.priceKopecks * item.quantity, 0);
}

const ORDER_READ_ROLES: ReadonlySet<Role> = new Set(['manager', 'support', 'admin']);

export function assertCanAccess(order: Order, actor: Actor): void {
  if (order.userId !== actor.userId && !ORDER_READ_ROLES.has(actor.role)) {
    throw new ForbiddenError('order belongs to another user');
  }
}

export function assertCanCancel(order: Order, actor: Actor): void {
  if (order.userId !== actor.userId && actor.role !== 'admin') {
    throw new ForbiddenError('only the owner or an admin can cancel this order');
  }
}

export function assertCancellable(order: Order): void {
  if (order.status !== 'pending' && order.status !== 'paid') {
    throw new ConflictError(`order is ${order.status} and cannot be cancelled`);
  }
  if (order.assemblyStarted) {
    throw new ConflictError('order assembly has started and the order cannot be cancelled');
  }
}

export function parseCancellationReason(reason: unknown): string {
  if (typeof reason !== 'string' || reason.trim().length === 0) {
    throw new ValidationError('cancellation reason is required');
  }
  return reason.trim();
}
