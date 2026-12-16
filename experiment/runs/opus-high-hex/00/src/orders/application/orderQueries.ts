import { isAdmin, type Principal } from '../../shared/application/Principal';
import type { Page } from '../../shared/application/ports';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanAccessOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';

export class GetOrder {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal, orderId: string): Promise<OrderDto> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    assertCanAccessOrder(principal, order);
    return toOrderDto(order);
  }
}

/** Покупатель получает только свои заказы; администратор — все (с необязательным фильтром по покупателю). */
export class ListOrders {
  constructor(private readonly orders: OrderRepository) {}

  async execute(principal: Principal, query: { page: Page; customerId?: string }): Promise<OrderDto[]> {
    const customerId = isAdmin(principal) ? query.customerId : principal.userId;
    const orders = await this.orders.list({ customerId }, query.page);
    return orders.map(toOrderDto);
  }
}
