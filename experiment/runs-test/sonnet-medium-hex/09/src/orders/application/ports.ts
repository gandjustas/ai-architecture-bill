import { Currency } from '../../shared/domain/currency';
import { CartItem, Order, OrderStatus } from '../domain/Order';

export interface CartRepository {
  getItems(userId: string): Promise<CartItem[]>;
  /** Adds quantity to existing line (or creates it). */
  addItem(userId: string, productId: string, quantity: number): Promise<void>;
  removeItem(userId: string, productId: string): Promise<boolean>;
  clear(userId: string): Promise<void>;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  listByUser(userId: string): Promise<Order[]>;
  /** Orders owned by the user plus all orders of the region (region may be null). */
  listVisibleToStaff(userId: string, region: string | null): Promise<Order[]>;
  /** Atomic compare-and-set of status. Returns false if current status != from. */
  transition(id: string, from: OrderStatus, to: OrderStatus): Promise<boolean>;
  /** Atomic cancel: succeeds only while status == from AND assembly has not started. */
  cancel(id: string, from: OrderStatus, reason: string, expectedPaidCents: number): Promise<boolean>;
  /** Undo of cancel() when the refund could not be made. */
  reopen(id: string, paidCents: number): Promise<void>;
  /** Atomically adds a payment to a pending order; null if not pending or it would be overpaid. */
  addPayment(id: string, amountCents: number): Promise<{ status: 'pending' | 'paid'; paidCents: number } | null>;
  /** Atomic: marks assembly as started if it was not yet and the order is pending/paid. */
  startAssembly(id: string, at: Date): Promise<boolean>;
}

export interface ProductInfo { id: string; name: string; priceCents: number; currency: Currency; stock: number }

/** Outbound port: what the orders context needs from the catalog context. */
export interface CatalogGateway {
  findProducts(ids: string[]): Promise<ProductInfo[]>;
  /** All-or-nothing stock decrement; returns ids that could not be reserved. */
  reserve(items: CartItem[]): Promise<string[]>;
  release(items: CartItem[]): Promise<void>;
}

/** Outbound port to the payments context: refund the successful payment of an order (throws on failure). */
export interface PaymentRefunds {
  refundOrder(orderId: string, reason: string): Promise<{ refundedCents: number; currency: Currency | null; methods: string[] }>;
}

/** Outbound port for customer notifications (e-mail / push / ...). Must not throw into business flow. */
export interface Notifier {
  notify(userId: string, subject: string, body: string): Promise<void>;
}
