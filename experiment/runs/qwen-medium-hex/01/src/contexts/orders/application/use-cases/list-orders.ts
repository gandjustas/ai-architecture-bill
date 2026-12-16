import { Role } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  execute(input: { userId: string; role: Role }): Promise<Order[]> {
    return input.role === 'admin' ? this.orders.listAll() : this.orders.listByUser(input.userId);
  }
}
