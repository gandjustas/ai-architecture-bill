import { Order, OrderStatus } from '../../domain/order';
import { ReturnItem } from '../../domain/returns';

export interface OrderRepository {
  add(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  listByUser(userId: string): Promise<Order[]>;
  listByRegion(region: string): Promise<Order[]>;
  /** Conditional status transition; returns false if current status differs from expected. */
  updateStatus(orderId: string, expected: OrderStatus, next: OrderStatus): Promise<boolean>;
  /** Sets assembly_started only for a not yet assembled pending_payment/paid order. */
  startAssembly(orderId: string): Promise<boolean>;
  listReturnedItems(orderId: string): Promise<ReturnItem[]>;
  /** Accumulates returned quantities per order item. */
  addReturnedItems(orderId: string, items: ReturnItem[]): Promise<void>;
}
