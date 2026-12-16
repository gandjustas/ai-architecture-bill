import { Actor } from '../../users/domain/user';
import { AccessPolicy } from '../../users/domain/access-policy';
import { Order } from '../domain/order';
import { OrderRepository } from '../domain/ports';

/**
 * Use case: list orders. Customers see only their own orders; managers and
 * administrators see every order of their own region; support sees its own.
 */
export class ListOrders {
  constructor(
    private readonly orders: OrderRepository,
    private readonly policy: AccessPolicy,
  ) {}

  execute(actor: Actor): Promise<Order[]> {
    return this.policy.canListAllOrders(actor)
      ? this.orders.listByRegion(actor.region)
      : this.orders.listByUser(actor.userId);
  }
}
