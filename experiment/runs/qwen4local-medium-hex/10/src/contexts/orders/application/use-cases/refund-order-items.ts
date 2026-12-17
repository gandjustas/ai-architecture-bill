import { Order } from '../../domain/order';
import { OrderRepository, CatalogGateway, PaymentClient, OrderActor } from '../ports';
import { NotFoundError, ForbiddenError, ConflictError, DomainError, ValidationError } from '../../../../shared/errors';
import { EventPublisher, DomainEvent } from '../../../../shared/event-bus';

export interface RefundOrderItemsInput {
  orderId: string;
  /** Кто выполняет возврат: только менеджер или администратор своего региона. */
  actor: OrderActor;
  /** Возвращаемые позиции: productId и количество единиц. */
  items: { productId: string; quantity: number }[];
  /** Причина возврата — передаётся инициатором. */
  reason: string;
}

const MAX_REASON_LENGTH = 500;

/**
 * Use case: частичный возврат денег за позиции заказа БЕЗ отмены заказа.
 * Правила:
 *  - выполняет только менеджер или администратор, и только по заказу своего региона;
 *  - заказ должен быть оплачен (доставка не мешает);
 *  - сумма возврата считается по возвращаемым позициям с учётом скидки заказа
 *    (пропорционально: subtotal позиций × total / subtotal заказа);
 *  - по одному заказу возможно несколько возвратов, в сумме не больше оплаченного;
 *  - возвращённые позиции возвращаются на склад;
 *  - если заказ оплачен несколькими платежами, возврат распределяется по ним
 *    (порт PaymentClient.refundAmount).
 */
export class RefundOrderItems {
  constructor(
    private readonly deps: {
      orders: OrderRepository;
      catalog: CatalogGateway;
      paymentClient: PaymentClient;
      events: EventPublisher;
    }
  ) {}

  async execute(input: RefundOrderItemsInput): Promise<Order> {
    const { orderId, actor } = input;

    // 1. Доступ: только сотрудник своего региона.
    if (actor.role !== 'admin' && actor.role !== 'manager') {
      throw new ForbiddenError('Возврат денег за позиции выполняет менеджер или администратор');
    }

    const order = await this.deps.orders.findById(orderId);
    if (!order) throw new NotFoundError('Заказ не найден');
    if (order.deliveryRegion !== actor.region) {
      throw new ForbiddenError('Возврат возможен только по заказам своего региона');
    }

    // 2. Возврат денег возможен только по оплаченному заказу.
    if (order.status !== 'paid' && order.status !== 'delivered') {
      throw new ConflictError(
        `Возврат денег возможен только по оплаченному заказу (статус «${order.status}»)`
      );
    }

    // 3. Валидация причины и позиций.
    const reason = String(input.reason ?? '').trim();
    if (!reason) {
      throw new ValidationError('Укажите причину возврата');
    }
    if (reason.length > MAX_REASON_LENGTH) {
      throw new ValidationError(`Причина возврата слишком длинная (не более ${MAX_REASON_LENGTH} символов)`);
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new ValidationError('Укажите позиции, которые возвращаются');
    }

    const entries = input.items.map((item) => ({
      productId: String(item.productId ?? ''),
      quantity: Number(item.quantity),
    }));
    for (const entry of entries) {
      if (!order.items.some((orderItem) => orderItem.productId === entry.productId)) {
        throw new DomainError(`Позиция ${entry.productId} не найдена в заказе`);
      }
      if (!Number.isInteger(entry.quantity) || entry.quantity <= 0) {
        throw new DomainError('Количество возвращаемой позиции должно быть положительным целым числом');
      }
      if (entry.quantity > order.availableRefundQuantity(entry.productId)) {
        throw new DomainError(
          `По позиции ${entry.productId} доступно к возврату ${order.availableRefundQuantity(entry.productId)} шт.`
        );
      }
    }

    // 4. Сумма возврата по позициям с учётом скидки заказа (пропорционально).
    const returnedSubtotal = entries.reduce((sum, entry) => {
      const item = order.items.find((i) => i.productId === entry.productId)!;
      return sum + item.priceKopecks * entry.quantity;
    }, 0);
    const refundKopecks = Math.floor(
      (returnedSubtotal * order.totalKopecks) / order.subtotalKopecks
    );
    if (refundKopecks <= 0) {
      throw new DomainError('Сумма возврата по позициям равна нулю');
    }

    // 5. Суммарный лимит: все возвраты заказа не больше оплаченного.
    const { amountKopecks: paidKopecks } = await this.deps.paymentClient.getPaidAmount({
      orderId: order.id,
    });
    if (order.totalRefundedKopecks + refundKopecks > paidKopecks) {
      throw new DomainError(
        `Сумма возвратов не может превышать оплаченную сумму: оплачено ${paidKopecks} коп., ` +
          `уже возвращено ${order.totalRefundedKopecks} коп., запрошено ${refundKopecks} коп.`
      );
    }

    // 6. Возврат через провайдера(ов): сумма распределяется по успешным платежам.
    const refund = await this.deps.paymentClient.refundAmount({
      orderId: order.id,
      amountKopecks: refundKopecks,
      currency: order.currency,
      reason,
    });
    if (!refund.success) {
      throw new DomainError(refund.reason ?? 'Не удалось вернуть средства');
    }

    // 7. Возвращённые позиции — на склад.
    await this.deps.catalog.increaseStock(entries);

    // 8. Фиксация возврата в заказе (домен проверит инварианты ещё раз).
    order.refundItems(entries, refundKopecks);
    await this.deps.orders.save(order);

    // 9. Доменное событие.
    const event: DomainEvent = {
      type: 'orders.order_items_refunded',
      occurredAt: new Date(),
      payload: {
        orderId: order.id,
        refundedBy: actor.userId,
        items: entries,
        refundKopecks,
        currency: order.currency,
        reason,
        distributedByPayments: refund.refundedParts,
      },
    };
    await this.deps.events.publish(event);

    return order;
  }
}
