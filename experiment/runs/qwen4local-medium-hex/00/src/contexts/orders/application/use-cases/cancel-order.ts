import { Order } from '../../domain/order';
import { OrderRepository, CatalogGateway } from '../ports';
import { NotFoundError, ForbiddenError, ConflictError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

/**
 * Use case: отмена неоплаченного заказа с возвратом остатков на склад.
 * Отмена возможна только пока заказ не оплачен.
 */
export class CancelOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      events: EventPublisher;
    }
  ) {}

  async execute(orderId: string, userId: string): Promise<Order> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');
    if (order.userId !== userId) {
      throw new ForbiddenError('Можно отменить только свой заказ');
    }
    if (!order.canBeCancelled) {
      throw new ConflictError(`Заказ в статусе «${order.status}» нельзя отменить`);
    }

    // Возврат остатков на склад через порт каталога.
    await this.deps.catalog.increaseStock(
      order.items.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );

    order.cancel();
    await this.deps.orders.save(order);

    const event: DomainEvent = {
      type: 'orders.order_cancelled',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
