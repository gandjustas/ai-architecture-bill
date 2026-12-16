import { assertPermission, type Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { ORDER_DELIVERED, type OrderDelivered } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanProcessOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';

/**
 * Администратор отмечает оплаченный заказ своего региона доставки доставленным;
 * после этого заказ нельзя отменить.
 */
export class MarkOrderDelivered {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderDto> {
    assertPermission(principal, 'orders.deliver');
    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      assertCanProcessOrder(principal, order, 'orders.deliver');

      const now = this.clock.now();
      order.markDelivered(now);
      await this.orders.update(order);

      const event: OrderDelivered = {
        type: ORDER_DELIVERED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
