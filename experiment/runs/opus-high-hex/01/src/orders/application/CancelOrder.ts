import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { ORDER_CANCELLED, type OrderCancelled } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanAccessOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway } from './ports';

/**
 * Отмена неоплаченного заказа (владельцем или администратором) с возвратом остатков на склад.
 * Заказ блокируется, поэтому отмена не может пройти одновременно с оплатой.
 */
export class CancelOrder {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(principal: Principal, orderId: string): Promise<OrderDto> {
    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      assertCanAccessOrder(principal, order);

      const now = this.clock.now();
      order.cancel(now);
      const lines = order.items.map((item) => ({ productId: item.productId, quantity: item.quantity }));
      await this.catalog.release(lines);
      await this.orders.update(order);

      const event: OrderCancelled = {
        type: ORDER_CANCELLED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        items: lines,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
