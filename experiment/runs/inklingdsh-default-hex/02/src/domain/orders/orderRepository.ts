import { Order } from './order';

/** Repository port for the orders context. Implemented in infrastructure. */
export interface OrderRepository {
  findById(id: string): Promise<Order | null>;
  findByUserId(userId: string): Promise<Order[]>;
  findAll(): Promise<Order[]>;
  save(order: Order): Promise<Order>;
}
