import { assertPermission, type Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, IdGenerator, TransactionManager } from '../../shared/application/ports';
import { ORDER_ITEMS_RETURNED, type OrderItemsReturned } from '../contracts/events';
import { OrderNotFoundError } from '../domain/errors';
import type { OrderReturnLine } from '../domain/Order';
import type { OrderRepository } from '../domain/repositories';
import { assertCanProcessOrder } from './access';
import { toOrderDto, type OrderDto } from './dto';
import type { CatalogGateway } from './ports';

/**
 * Возврат части позиций заказа с возвратом денег, без отмены заказа. Выполняет менеджер или
 * администратор региона доставки (право orders.return_items). Сумму считает агрегат Order — по
 * возвращаемым позициям с учётом скидки; сумма всех возвратов не превышает оплаченного.
 *
 * В одной транзакции: заказ блокируется, возврат фиксируется в заказе, позиции возвращаются на склад,
 * публикуется OrderItemsReturned. Контекст payments по этому событию (в той же транзакции) возвращает
 * деньги, распределяя сумму по успешным платежам заказа. Если провайдер отказал, транзакция
 * откатывается целиком: позиции не возвращены, остатки не изменились.
 */
export class ReturnOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(
    principal: Principal,
    input: { orderId: string; items: readonly OrderReturnLine[]; reason: string },
  ): Promise<OrderDto> {
    assertPermission(principal, 'orders.return_items');
    return this.tx.runInTransaction(async () => {
      const order = await this.orders.lockById(input.orderId);
      if (!order) throw new OrderNotFoundError(input.orderId);
      assertCanProcessOrder(principal, order, 'orders.return_items');

      const now = this.clock.now();
      const record = order.returnItems(this.ids.newId(), input.items, input.reason, now);
      await this.catalog.release(record.items);
      await this.orders.update(order);

      const event: OrderItemsReturned = {
        type: ORDER_ITEMS_RETURNED,
        occurredAt: now,
        orderId: order.id,
        customerId: order.customerId,
        returnId: record.returnId,
        items: record.items,
        refundMinor: record.amountMinor,
        currency: order.currency,
        reason: record.reason,
      };
      await this.events.publish(event);
      return toOrderDto(order);
    });
  }
}
