import { Actor } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  execute(actor: Actor): Promise<Order[]> {
    if (actor.role === 'admin' || actor.role === 'manager') {
      return this.orders.listByRegion(actor.region);
    }
    return this.orders.listByUser(actor.userId);
  }
}
