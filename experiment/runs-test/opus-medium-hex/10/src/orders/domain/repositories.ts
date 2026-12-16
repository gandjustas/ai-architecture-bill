import { Cart } from './cart';
import { Order } from './order';

export interface CartRepository {
  /** Returns the customer's cart (empty if nothing was added yet). */
  get(customerId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

export interface OrderRepository {
  findById(id: string): Promise<Order | null>;
  /** Loads the order and locks it until the surrounding transaction ends. */
  findByIdForUpdate(id: string): Promise<Order | null>;
  listByCustomer(customerId: string): Promise<Order[]>;
  listByRegion(region: string): Promise<Order[]>;
  save(order: Order): Promise<void>;
}
