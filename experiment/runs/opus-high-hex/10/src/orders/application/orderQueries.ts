import { regionScopeOf, type Principal } from '../../shared/application/Principal';
import type { Page } from '../../shared/application/ports';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderFilter, OrderRepository } from '../domain/repositories';
import { assertCanViewOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    assertCanViewOrder(principal, order);
    return toOrderDto(order);
  }
}

/**
 * Покупатель (и любой, у кого нет права orders.view_any) получает только свои заказы;
 * менеджер и администратор — заказы своего региона доставки, с необязательным фильтром по покупателю.
 * Сотрудник без назначенного региона получает пустой список.
 */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal, query: { page: Page; customerId?: string }): Promise<OrderDto[]> {
    const region = regionScopeOf(principal, 'orders.view_any');
    if (region === null) return [];
    const filter: OrderFilter =
      region === undefined
        ? { customerId: principal.userId }
        : { customerId: query.customerId, deliveryRegion: region };
    const orders = await this.orders.list(filter, query.page);
    return orders.map(toOrderDto);
  }
}
