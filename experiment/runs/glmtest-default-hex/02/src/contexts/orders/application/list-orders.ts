import { Actor } from '../../users/domain/user';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/**
 * Use case: list orders. Customers see only their own orders,
 * administrators see every order in the system.
 */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  execute(actor: Actor): Promise<Order[]> {
    return actor.role === 'admin'
      ? this.orders.listAll()
      : this.orders.listByUser(actor.userId);
  }
}
