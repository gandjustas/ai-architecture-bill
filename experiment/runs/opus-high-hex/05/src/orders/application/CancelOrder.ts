import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { ORDER_CANCELLED, type OrderCancelled } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanCancelOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway } from './ports';

/**
 * Отмена заказа владельцем или администратором (право orders.cancel_any), пока заказ не доставлен.
 * Менеджер видит чужие заказы, но отменить их не может; поддержка не может отменить чужой заказ,
 * а значит, и вызвать возврат денег.
 *
 * В одной транзакции: заказ блокируется и отменяется, остатки возвращаются на склад,
 * публикуется OrderCancelled. Если заказ был оплачен, событие несёт сумму к возврату —
 * контекст payments возвращает деньги через того же провайдера, которым платили,
 * а контекст notifications уведомляет покупателя (после фиксации транзакции).
 * Если возврат денег не удался, транзакция откатывается и заказ остаётся неотменённым.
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
      assertCanCancelOrder(principal, order);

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
        totalMinor: order.total.amountMinor,
        currency: order.currency,
        refundMinor: order.refundDue()?.amountMinor ?? null,
        cancelledBy: order.isOwnedBy(principal.userId) ? 'customer' : 'admin',
        items: lines,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
