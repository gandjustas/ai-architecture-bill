import { Currency } from '../shared/currency';
import { Order, OrderStatus } from './order';
import { Cart, CartItem } from './cart';

/**
 * Outbound ports of the "orders" context.
 *
 * CatalogGateway and PaymentService are the only ways the orders context
 * talks to the catalog and payments contexts: explicit interfaces declared
 * here, implemented (or bridged) in the infrastructure/wiring layer.
 */

export interface OrderRepository {
  save(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  findByUser(userId: string): Promise<Order[]>;
  /** Orders whose delivery region equals the given region. */
  findByRegion(region: string): Promise<Order[]>;
  findAll(): Promise<Order[]>;
  setStatus(id: string, status: OrderStatus): Promise<void>;
  /** Marks (or unmarks) the assembly stage of the order. */
  setAssemblyStarted(id: string, started: boolean): Promise<void>;
}

export interface CartRepository {
  get(userId: string): Promise<Cart>;
  addItem(userId: string, item: CartItem): Promise<void>;
  removeItem(userId: string, productId: string): Promise<void>;
  clear(userId: string): Promise<void>;
}

/** Minimal read-only view of a catalog product needed by the orders context. */
export interface CatalogProductInfo {
  id: string;
  name: string;
  priceCents: number;
  currency: Currency;
  stock: number;
}

/**
 * Cross-context port "orders -> catalog".
 * reserve() must atomically decrease stock and fail if there is not enough;
 * release() returns reserved goods back to stock (order cancellation /
 * compensating rollback of a failed checkout).
 */
export interface CatalogGateway {
  getProduct(productId: string): Promise<CatalogProductInfo | null>;
  reserve(productId: string, quantity: number): Promise<void>;
  release(productId: string, quantity: number): Promise<void>;
}

/** Payment method selected by the buyer at checkout. */
export type PaymentMethod = 'card' | 'paypal';

/** Cross-context port "orders -> payments". */
export interface PaymentService {
  pay(input: {
    orderId: string;
    amountCents: number;
    currency: Currency;
    method: PaymentMethod;
    /** Required when method = "card". */
    cardNumber?: string;
    /** Required when method = "paypal". */
    payerEmail?: string;
  }): Promise<{ approved: boolean; paymentId: string }>;

  /** Sum of successful (approved) payments of the order, in minor units. */
  paidAmount(input: { orderId: string }): Promise<number>;

  /**
   * Refunds ALL remaining successful payments of the order through the
   * providers they were paid with. The canceller's reason is recorded in
   * every refund. Returns the number of refunds created.
   */
  refund(input: { orderId: string; reason: string }): Promise<{ refundedCount: number }>;

  /**
   * Refunds part of the paid amount WITHOUT cancelling the order. The
   * amount is distributed across the approved payments; the total of all
   * refunds may never exceed the paid amount. Returns the number of
   * provider refund records created.
   */
  refundAmount(input: {
    orderId: string;
    amountCents: number;
    reason?: string;
    items?: Array<{ productId: string; quantity: number }>;
  }): Promise<{ refundedCount: number }>;

  /** Quantities of order positions already returned through refunds. */
  refundedQuantities(input: {
    orderId: string;
  }): Promise<Array<{ productId: string; quantity: number }>>;
}

/**
 * Cross-context port "orders -> notifications": the orders context asks
 * to inform the buyer about order lifecycle events.
 */
export interface OrderNotifier {
  notifyOrderCancelled(input: {
    userId: string;
    orderId: string;
    totalCents: number;
    currency: Currency;
    refunded: boolean;
    /** Cancellation reason provided by the person who cancels. */
    reason: string;
  }): Promise<void>;
}