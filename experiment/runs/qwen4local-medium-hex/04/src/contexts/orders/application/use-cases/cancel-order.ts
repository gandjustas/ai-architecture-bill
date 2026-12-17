import { Order } from '../../domain/order';
import { OrderRepository, CatalogGateway, PaymentClient, NotificationSender, ActorRole } from '../ports';
import { NotFoundError, ForbiddenError, DomainError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface CancelOrderInput {
  orderId: string;
  /** Кто отменяет: свой заказ — покупатель, любой — администратор. */
  actor: { userId: string; role: ActorRole };
}

/**
 * Use case: отмена заказа.
 *  - неоплаченный заказ: просто возврат остатков на склад;
 *  - оплаченный заказ: сначала возврат денег через того же провайдера
 *    (порт PaymentClient), затем возврат остатков;
 *  - доставленный заказ отмене не подлежит (инвариант домена).
 * Отменить чужой заказ может только администратор; остальные — только свои.
 * Покупателю отправляется уведомление (порт NotificationSender, отправка — заглушка).
 */
export class CancelOrder {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      paymentClient: PaymentClient;
      notifier: NotificationSender;
      events: EventPublisher;
    }
  ) {}

  async execute(input: CancelOrderInput): Promise<Order> {
    const { orderId, actor } = input;

    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');

    const isOwner = order.userId === actor.userId;
    const isAdmin = actor.role === 'admin';
    if (!isOwner && !isAdmin) {
      throw new ForbiddenError('Можно отменить только свой заказ');
    }
    if (!order.canBeCancelled) {
      throw new DomainError(`Заказ в статусе «${order.status}» нельзя отменить`);
    }

    const wasPaid = order.isPaid;

    // 1. Если заказ оплачен — возвращаем деньги через провайдера, которым платили.
    if (wasPaid) {
      const refund = await this.deps.paymentClient.refund({
        orderId: order.id,
        amountKopecks: order.totalKopecks,
        // Возврат проходит в валюте заказа.
        currency: order.currency,
      });
      if (!refund.success) {
        throw new DomainError(refund.reason ?? 'Не удалось вернуть средства');
      }
    }

    // 2. Возврат остатков на склад через порт каталога.
    await this.deps.catalog.increaseStock(
      order.items.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );

    // 3. Смена статуса (домен проверит, что отмена допустима).
    order.cancel();
    await this.deps.orders.save(order);

    // 4. Уведомление покупателю (отправка — заглушка).
    await this.deps.notifier.send({
      userId: order.userId,
      orderId: order.id,
      message: wasPaid
        ? `Заказ ${order.id} отменён. Средства в размере ${order.totalKopecks} коп. возвращены на карту/счёт.`
        : `Заказ ${order.id} отменён.`,
    });

    // 5. Доменное событие.
    const event: DomainEvent = {
      type: 'orders.order_cancelled',
      occurredAt: new Date(),
      payload: { orderId: order.id, userId: order.userId, cancelledBy: actor.userId, wasPaid, totalKopecks: order.totalKopecks },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
