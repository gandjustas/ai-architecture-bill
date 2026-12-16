import { CartItem } from '../domain/cart';
import { Order, OrderStatus, ProductSnapshot } from '../domain/order';

export interface StockItem {
  productId: string;
  quantity: number;
}

/** Cross-context contract to the catalog context. */
export interface CatalogPort {
  getProductsByIds(ids: string[]): Promise<ProductSnapshot[]>;
  reserveStock(items: StockItem[]): Promise<void>;
  releaseStock(items: StockItem[]): Promise<void>;
}

export interface CartRepository {
  getItems(userId: string): Promise<CartItem[]>;
  add(userId: string, productId: string, quantity: number): Promise<void>;
  setQuantity(userId: string, productId: string, quantity: number): Promise<void>;
  remove(userId: string, productId: string): Promise<void>;
  clear(userId: string): Promise<void>;
}

/** Cross-context contract to the payments context. */
export interface RefundPort {
  refundOrder(orderId: string, reason: string): Promise<{ refundedKopecks: number }>;
  refundAmount(
    orderId: string,
    amountKopecks: number,
    reason: string,
  ): Promise<{ refundedKopecks: number }>;
}

export interface CancelledOrderNotification {
  userId: string;
  orderId: string;
  refundedKopecks: number;
  reason: string;
}

export interface OrderNotifier {
  orderCancelled(notification: CancelledOrderNotification): Promise<void>;
}

export interface OrderRepository {
  create(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  findByIdForUpdate(id: string): Promise<Order | null>;
  listByUser(userId: string): Promise<Order[]>;
  listByRegion(region: string): Promise<Order[]>;
  updateStatus(id: string, from: OrderStatus, to: OrderStatus): Promise<boolean>;
  markAssemblyStarted(id: string): Promise<boolean>;
  addRefundedQuantities(orderId: string, items: StockItem[]): Promise<void>;
}
