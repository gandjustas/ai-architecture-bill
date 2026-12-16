import { ConflictError, NotFoundError, ValidationError } from '../shared/errors';
import { Currency, isCurrency } from '../shared/currency';
import { calculateDiscount, PROMO_SALE20_CODE } from './discount';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface OrderItem {
  readonly id: string;
  readonly orderId: string;
  readonly productId: string;
  readonly productName: string;
  /** Unit price in minor units, captured at order time. */
  readonly unitPriceKopecks: number;
  readonly quantity: number;
  /** Currency this item is denominated in — must be the same for all items in the order. */
  readonly currency: Currency;
}

export interface Order {
  readonly id: string;
  readonly userId: string;
  readonly status: OrderStatus;
  /** Sum of unitPrice × quantity before discounts. */
  readonly subtotalKopecks: number;
  /** Discount amount in minor units (subtotal − total). */
  readonly discountKopecks: number;
  /** Promo code applied to the order (normalized/upper-cased), null if none. */
  readonly promoCode: string | null;
  /** Total price in minor units (kopecks/cents) — subtotal minus discount. */
  readonly totalKopecks: number;
  /** Currency of the whole order — all items share it. */
  readonly currency: Currency;
  readonly items: readonly OrderItem[];
  /**
   * Assembly start timestamp. `null` while the order has not entered assembly.
   * An order may be cancelled only before assembly starts.
   */
  readonly assemblyStartedAt: Date | null;
  /** Reason provided by the canceller — set at cancellation time, null otherwise. */
  readonly cancellationReason: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function calculateTotal(items: readonly { unitPriceKopecks: number; quantity: number }[]): number {
  return items.reduce((sum, item) => sum + item.unitPriceKopecks * item.quantity, 0);
}

/**
 * Creates a new order in `pending_payment` status.
 * Items must already carry their own id / orderId (ids are assigned by the caller).
 * All items must be denominated in the same currency.
 */
export function createOrder(input: {
  id: string;
  userId: string;
  items: readonly OrderItem[];
  promoCode?: string | null;
  createdAt?: Date;
}): Order {
  if (!input.id) throw new ValidationError('Order id is required');
  if (!input.userId) throw new ValidationError('Order userId is required');
  if (input.items.length === 0) throw new ValidationError('Order must contain at least one item');
  const currencies = new Set<Currency>();
  for (const item of input.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new ValidationError('Order item quantity must be a positive integer');
    }
    if (!Number.isInteger(item.unitPriceKopecks) || item.unitPriceKopecks < 0) {
      throw new ValidationError('Order item unit price must be a non-negative integer (kopecks)');
    }
    if (!isCurrency(item.currency)) {
      throw new ValidationError(`Unsupported currency for item: ${item.currency}`);
    }
    if (item.orderId !== input.id) {
      throw new ValidationError('Order item orderId must match the order id');
    }
    currencies.add(item.currency);
  }
  if (currencies.size > 1) {
    throw new ValidationError('Order cannot mix products in different currencies');
  }

  // Normalize and validate the promo code — unknown codes are rejected.
  let promoCode: string | null = null;
  if (input.promoCode != null && input.promoCode.trim().length > 0) {
    const normalized = input.promoCode.trim().toUpperCase();
    if (normalized !== PROMO_SALE20_CODE) {
      throw new ValidationError(`Unknown promo code: ${normalized}`);
    }
    promoCode = normalized;
  }

  const currency = [...currencies][0]!;
  const subtotalKopecks = calculateTotal(input.items);
  const { discountKopecks } = calculateDiscount(subtotalKopecks, currency, promoCode);
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    userId: input.userId,
    status: 'pending_payment',
    subtotalKopecks,
    discountKopecks,
    promoCode,
    totalKopecks: subtotalKopecks - discountKopecks,
    currency,
    items: [...input.items],
    assemblyStartedAt: null,
    cancellationReason: null,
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

export function startAssembly(order: Order, at?: Date): Order {
  if (order.status === 'delivered') throw new ConflictError('Cannot start assembly for a delivered order');
  if (order.status === 'cancelled') throw new ConflictError('Cannot start assembly for a cancelled order');
  if (order.assemblyStartedAt) throw new ConflictError('Assembly has already started for this order');
  const now = at ?? new Date();
  return { ...order, assemblyStartedAt: now, updatedAt: now };
}

export function markOrderDelivered(order: Order): Order {
  if (order.status === 'delivered') throw new ConflictError('Order is already delivered');
  if (order.status === 'cancelled') throw new ConflictError('Cannot deliver a cancelled order');
  if (order.status !== 'paid') throw new ConflictError('Order must be paid before it can be delivered');
  return { ...order, status: 'delivered', updatedAt: new Date() };
}

/**
 * Cancels an order — only while assembly has not started.
 * The reason is required and persisted on the order.
 */
export function cancelOrder(order: Order, reason: string): Order {
  if (order.status === 'delivered') throw new ConflictError('Cannot cancel a delivered order');
  if (order.status === 'cancelled') throw new ConflictError('Order is already cancelled');
  if (order.assemblyStartedAt) {
    throw new ConflictError('Cannot cancel an order that assembly has started');
  }
  if (!reason || reason.trim().length === 0) {
    throw new ValidationError('Cancellation reason is required');
  }
  return { ...order, status: 'cancelled', cancellationReason: reason.trim(), updatedAt: new Date() };
}

export function mustFindOrder(order: Order | null): Order {
  if (!order) throw new NotFoundError('Order');
  return order;
}
