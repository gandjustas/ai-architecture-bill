import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import { ORDER_CANCELLED, type OrderCancelled } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderRepository } from '../domain/repositories';
import { assertCanCancelOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway } from './ports';

/**
 * Отмена заказа владельцем или сотрудником региона доставки (менеджер или администратор, право
 * orders.cancel_any) с указанием причины. Заказ другого региона сотруднику не виден (404).
 * Отменить можно, пока сборка заказа не началась (и, тем более, пока он не доставлен) —
 * это правило проверяет агрегат Order. Поддержка не может отменить чужой заказ, а значит, и вызвать возврат денег.
 *
 * В одной транзакции: заказ блокируется и отменяется, остатки возвращаются на склад,
 * публикуется OrderCancelled с причиной. Если заказ был оплачен, событие несёт сумму к возврату —
 * контекст payments возвращает деньги через того же провайдера, которым платили, и передаёт ему причину,
 * а контекст notifications сообщает покупателю об отмене и её причине (после фиксации транзакции).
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

  async execute(principal: Principal, input: { orderId: string; reason: string }): Promise<OrderDto> {
    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(input.orderId);
      if (!order) throw new OrderNotFoundError(input.orderId);
      assertCanCancelOrder(principal, order);

      const now = this.clock.now();
      order.cancel(input.reason, now);
      // Позиции, уже возвращённые по возвратам, на складе — возвращаем только оставшиеся.
      const lines = order.remainingLines();
      if (lines.length > 0) await this.catalog.release(lines);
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
        reason: order.cancellationReason!,
        items: lines,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
