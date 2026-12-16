import { Order } from './order';

/** Port: persistence of orders. Implementation lives in infrastructure. */
export interface OrderRepository {
  /** Inserts a new order or updates an existing one (status). */
  save(order: Order): Promise<void>;
  findById(orderId: string): Promise<Order | null>;
  listByUser(userId: string, limit: number, offset: number): Promise<Order[]>;
  listAll(limit: number, offset: number): Promise<Order[]>;
}
