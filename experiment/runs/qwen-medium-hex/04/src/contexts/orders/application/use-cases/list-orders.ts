import { Role } from '../../../../shared/domain/actor';
import { Order } from '../../domain/order';
import { OrderRepository } from '../ports/order-repository';

export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  execute(input: { userId: string; role: Role }): Promise<Order[]> {
    const seesAll = input.role === 'admin' || input.role === 'manager';
    return seesAll ? this.orders.listAll() : this.orders.listByUser(input.userId);
  }
}
