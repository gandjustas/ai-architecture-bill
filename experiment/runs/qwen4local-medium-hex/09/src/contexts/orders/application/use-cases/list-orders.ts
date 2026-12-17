import { Order } from '../../domain/order';
import { OrderRepository } from '../ports';
import { Region } from '../../../../shared/region';

/** Use case: список заказов текущего покупателя. */
export class ListUserOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(userId: string): Promise<Order[]> {
    return this.orders.findByUserId(userId);
  }
}

/**
 * Use case: список заказов определённого региона.
 * Менеджер и администратор видят только заказы своего региона доставки.
 */
export class ListRegionOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(region: Region): Promise<Order[]> {
    const all = await this.orders.findAll();
    return all.filter((order) => order.deliveryRegion === region);
  }
}
