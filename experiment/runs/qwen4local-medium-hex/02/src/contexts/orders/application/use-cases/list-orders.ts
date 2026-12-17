import { Order } from '../../domain/order';
import { OrderRepository } from '../ports';

/** Use case: список заказов текущего покупателя. */
export class ListUserOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(userId: string): Promise<Order[]> {
    return this.orders.findByUserId(userId);
  }
}

/** Use case: список всех заказов (администратор). */
export class ListAllOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(): Promise<Order[]> {
    return this.orders.findAll();
  }
}
