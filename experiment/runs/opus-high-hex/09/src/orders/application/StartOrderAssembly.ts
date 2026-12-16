import { assertPermission, type Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { ORDER_ASSEMBLY_STARTED, type OrderAssemblyStarted } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanProcessOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';

/**
 * Склад начинает собирать заказ (право orders.assemble, только заказы своего региона доставки). Ставит признак «сборка начата»:
 * после этого заказ нельзя отменить — ни оплаченный, ни неоплаченный.
 * Заказ блокируется, поэтому начало сборки и отмена не проходят одновременно.
 */
export class StartOrderAssembly {
  constructor(
    private readonly orders: OrderRepository,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderDto> {
    assertPermission(principal, 'orders.assemble');
    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      assertCanProcessOrder(principal, order, 'orders.assemble');

      const now = this.clock.now();
      order.startAssembly(now);
      await this.orders.update(order);

      const event: OrderAssemblyStarted = {
        type: ORDER_ASSEMBLY_STARTED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
