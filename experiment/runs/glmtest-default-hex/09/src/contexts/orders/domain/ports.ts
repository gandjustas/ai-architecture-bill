import { CartLine } from './cart';
import { Order, OrderStatus } from './order';
import { Currency } from '../../../shared/money';
import { Region } from '../../../shared/regions';

export { CartLine };

/** Read model of a catalog product as seen by the orders context. */
export interface ProductView {
  id: string;
  title: string;
  priceMinorUnits: number;
  currency: Currency;
  stock: number;
}

/** Port: persistence of carts. */
export interface CartRepository {
  getLines(userId: string): Promise<CartLine[]>;
  saveLines(userId: string, lines: readonly CartLine[]): Promise<void>;
}

/** Port: persistence of orders. */
export interface OrderRepository {
  save(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  listByUser(userId: string): Promise<Order[]>;
  /** All orders of one region (staff listing scope). */
  listByRegion(region: Region): Promise<Order[]>;
  /** Persists a status transition; the cancellation reason travels with it. */
  updateStatus(id: string, status: OrderStatus, cancellationReason: string | null): Promise<void>;
  updateAssemblyStarted(id: string, assemblyStarted: boolean): Promise<void>;
}

/**
 * Port: the only way the orders context talks to the catalog context.
 * Implemented in the composition root by an adapter over catalog services.
 */
export interface CatalogGateway {
  getProduct(productId: string): Promise<ProductView | null>;
  /** Atomically reserves stock; returns false when there is not enough of it. */
  reserveStock(lines: readonly CartLine[]): Promise<boolean>;
  /** Puts reserved stock back (used when an order is cancelled). */
  releaseStock(lines: readonly CartLine[]): Promise<void>;
}

/**
 * Port: money refund for a cancelled order. The orders context does not know
 * how the order was paid; the payments context picks the original provider.
 * Implemented in the composition root by an adapter over payment services.
 */
export interface OrderRefundPort {
  /**
   * Refunds the successful payment of this order. The cancellation reason is
   * recorded on the refund. Returns false when there was no successful
   * payment or the gateway declined the refund.
   */
  refundOrderPayment(orderId: string, reason: string): Promise<boolean>;
}

/** Port: customer notifications about order events (sending is stubbed). */
export interface OrderEventNotifier {
  /** Fired after an order was successfully cancelled. */
  notifyOrderCancelled(order: Order, refunded: boolean): Promise<void>;
}
