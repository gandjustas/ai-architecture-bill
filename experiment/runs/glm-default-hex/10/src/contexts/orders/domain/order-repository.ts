import { Order } from './order';

/** Port: persistence of orders. Implementation lives in infrastructure. */
export interface OrderRepository {
  /** Inserts a new order or updates an existing one (status/flags). */
  save(order: Order): Promise<void>;
  findById(orderId: string): Promise<Order | null>;
  listByUser(userId: string, limit: number, offset: number): Promise<Order[]>;
  /** Regional staff views: orders of one delivery region, paginated. */
  listByRegion(region: string, limit: number, offset: number): Promise<Order[]>;
  listByUserInRegion(userId: string, region: string, limit: number, offset: number): Promise<Order[]>;
}
