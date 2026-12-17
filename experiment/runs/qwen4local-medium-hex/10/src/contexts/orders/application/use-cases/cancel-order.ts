import { Order } from '../../domain/order';
import { OrderRepository, CatalogGateway, PaymentClient, NotificationSender, OrderActor } from '../ports';
import { NotFoundError, ForbiddenError, DomainError, ValidationError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface CancelOrderInput {
  orderId: string;
  /** Кто отменяет: свой заказ — покупатель; чужой — только сотрудник своего региона. */
  actor: OrderActor;
  /** Причина отмены — передаётся тот, кто отменяет; уходит в возврат и уведомление. */
  reason: string;
}

const MAX_REASON_LENGTH = 500;

/**
 * Use case: отмена заказа.
 * Правила (инварианты домена и доступа):
 *  - покупатель отменяет только свой заказ (регион не важен);
 *  - менеджер и администратор отменяют только заказы своего региона;
 *  - отмена возможна только пока сборка не началась (и для оплаченного, и для неоплаченного);
 *  - доставленный заказ отмене не подлежит.
 *  - при отмене возвращаются ВСЕ успешные платежи заказа (включая частичные
 *    и оплаченные разными способами) через их провайдеров, а также остатки на склад.
 * Причина отмены передаётся инициатором, указывается в возврате и в уведомлении.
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

    const reason = String(input.reason ?? '').trim();
    if (!reason) {
      throw new ValidationError('Укажите причину отмены заказа');
    }
    if (reason.length > MAX_REASON_LENGTH) {
      throw new ValidationError(`Причина отмены слишком длинная (не более ${MAX_REASON_LENGTH} символов)`);
    }

    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');

    const isOwner = order.userId === actor.userId;
    const isStaffOfOrderRegion =
      (actor.role === 'admin' || actor.role === 'manager') &&
      order.deliveryRegion === actor.region;
    if (!isOwner && !isStaffOfOrderRegion) {
      throw new ForbiddenError('Можно отменить только свой заказ или заказ своего региона');
    }
    // Домен проверит, что отмена допустима (сборка не начата, статус подходит).
    if (!order.canBeCancelled) {
      throw new DomainError(
        order.assemblyStarted
          ? 'Заказ нельзя отменить: сборка уже начата'
          : `Заказ в статусе «${order.status}» нельзя отменить`
      );
    }

    const wasPaid = order.isPaid;

    // 1. Возврат всех успешных платежей заказа (включая частичные и оплаченные
    //    разными способами) через провайдеров, которыми они проводились.
    //    Для заказа без успешных платежей это не ошибка — возвращать нечего.
    const refund = await this.deps.paymentClient.refundOrder({
      orderId: order.id,
      // Возврат проходит в валюте заказа.
      currency: order.currency,
      reason,
    });
    if (!refund.success) {
      throw new DomainError(refund.reason ?? 'Не удалось вернуть средства');
    }
    const refundedCount = refund.refundedCount ?? 0;
    const refundedKopecks = refund.refundedKopecks ?? 0;

    // 2. Возврат остатков на склад через порт каталога.
    await this.deps.catalog.increaseStock(
      order.items.map((item) => ({ productId: item.productId, quantity: item.quantity }))
    );

    // 3. Смена статуса (домен проверит инварианты ещё раз).
    order.cancel();
    await this.deps.orders.save(order);

    // 4. Уведомление покупателю с причиной отмены (отправка — заглушка).
    await this.deps.notifier.send({
      userId: order.userId,
      orderId: order.id,
      message:
        refundedCount > 0
          ? `Заказ ${order.id} отменён. Причина: ${reason}. ` +
            `Возвращено ${refundedKopecks} коп. по ${refundedCount} платёж(ам) на карту/счёт.`
          : `Заказ ${order.id} отменён. Причина: ${reason}.`,
    });

    // 5. Доменное событие.
    const event: DomainEvent = {
      type: 'orders.order_cancelled',
      occurredAt: new Date(),
      payload: {
        orderId: order.id,
        userId: order.userId,
        cancelledBy: actor.userId,
        reason,
        wasPaid,
        refundedCount,
        refundedKopecks,
      },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
