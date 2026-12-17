import { Order } from '../../domain/order';
import { OrderRepository, CatalogGateway, PaymentClient, NotificationSender, ActorRole } from '../ports';
import { NotFoundError, ForbiddenError, DomainError, ValidationError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface CancelOrderInput {
  orderId: string;
  /** Кто отменяет: свой заказ — покупатель, любой — администратор. */
  actor: { userId: string; role: ActorRole };
  /** Причина отмены — передаётся тот, кто отменяет; уходит в возврат и уведомление. */
  reason: string;
}

const MAX_REASON_LENGTH = 500;

/**
 * Use case: отмена заказа.
 * Правила (инварианты домена):
 *  - отмена возможна только пока сборка не началась (и для оплаченного, и для неоплаченного);
 *  - доставленный заказ отмене не подлежит.
 *  - неоплаченный заказ: возврат остатков на склад;
 *  - оплаченный заказ: сначала возврат денег через провайдера, оплатившего заказ,
 *    затем возврат остатков.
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
    const isAdmin = actor.role === 'admin';
    if (!isOwner && !isAdmin) {
      throw new ForbiddenError('Можно отменить только свой заказ');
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

    // 1. Если заказ оплачен — возвращаем деньги через провайдера, которым платили,
    //    указывая причину отмены.
    if (wasPaid) {
      const refund = await this.deps.paymentClient.refund({
        orderId: order.id,
        amountKopecks: order.totalKopecks,
        // Возврат проходит в валюте заказа.
        currency: order.currency,
        reason,
      });
      if (!refund.success) {
        throw new DomainError(refund.reason ?? 'Не удалось вернуть средства');
      }
    }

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
      message: wasPaid
        ? `Заказ ${order.id} отменён. Причина: ${reason}. ` +
          `Средства в размере ${order.totalKopecks} коп. возвращены на карту/счёт.`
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
        totalKopecks: order.totalKopecks,
      },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
