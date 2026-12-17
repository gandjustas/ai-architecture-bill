import { Order } from '../../domain/order';
import { OrderRepository } from '../ports';
import { NotFoundError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

/**
 * Use case: отметка «сборка начата» (выставляется сотрудником — менеджером
 * или администратором). После этого заказ отмене не подлежит.
 */
export class StartOrderAssembly {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      events: EventPublisher;
    }
  ) {}

  async execute(orderId: string, actorUserId: string): Promise<Order> {
    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');

    order.startAssembly();
    await this.deps.orders.save(order);

    const event: DomainEvent = {
      type: 'orders.assembly_started',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId: order.userId, startedBy: actorUserId },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
