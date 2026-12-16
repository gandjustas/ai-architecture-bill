import type { Order, OrderStatus } from '../domain/order.js';
import type { Currency } from '../../../shared/currency.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

export interface OrderItemInput {
  productId: string;
  quantity: number;
  /** Unit price snapshot in kopecks. */
  priceKopecks: number;
}

export interface CreateOrderInput {
  userId: string;
  /** Uniform currency of all items (validated before the transaction). */
  currency: Currency;
  items: OrderItemInput[];
  /** Sum of items before any discount. */
  subtotalKopecks: number;
  /** Discount applied to the subtotal (0 when none). */
  discountKopecks: number;
  /** Promo code used at placement (normalized, e.g. "SALE20"). */
  promoCode: string | null;
  /** Delivery region derived from the delivery address supplied at checkout. */
  deliveryRegion: string | null;
}

/** Persistence port for the orders context. */
export interface OrdersRepository {
  createWithItems(input: CreateOrderInput, exec?: TransactionHandle): Promise<Order>;
  findById(id: string, exec?: TransactionHandle): Promise<Order | null>;
  findByUserId(userId: string, exec?: TransactionHandle): Promise<Order[]>;
  findAll(exec?: TransactionHandle): Promise<Order[]>;
  /** Orders whose delivery region equals the given region (case-insensitive exact match). */
  findByRegion(region: string, exec?: TransactionHandle): Promise<Order[]>;
  updateStatus(
    id: string,
    status: OrderStatus,
    fields?: {
      paidAt?: Date | null;
      deliveredAt?: Date | null;
      cancelledAt?: Date | null;
      assemblyStartedAt?: Date | null;
    },
    exec?: TransactionHandle,
  ): Promise<Order>;
}
