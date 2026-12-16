import { CartLine } from './cart';
import { Order, OrderStatus } from './order';

export { CartLine };

/** Read model of a catalog product as seen by the orders context. */
export interface ProductView {
  id: string;
  title: string;
  priceKopecks: number;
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
  listAll(): Promise<Order[]>;
  updateStatus(id: string, status: OrderStatus): Promise<void>;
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
