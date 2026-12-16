import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import { OrderAccessPolicy } from '../domain/accessPolicy';
import { OrderNotFoundError, OrderReturnForbiddenError, RefundFailedError } from '../domain/errors';
import type { RefundReceipt } from '../domain/Order';
import type { OrderRepository } from '../domain/repositories';
import { parseReturnItems, parseReturnReason, type ReturnItem } from '../domain/returns';
import { toOrderDto, toOrderReturnDto, type OrderDto, type OrderReturnDto } from './dto';
import type { CatalogGateway, PaymentsGateway } from './ports';

export interface ReturnOrderItemsCommand {
  readonly items: readonly ReturnItem[];
  readonly reason: string;
}

/**
 * Менеджер или администратор региона заказа возвращает покупателю деньги за часть позиций, не отменяя заказ.
 * Сумма — по позициям с учётом скидки заказа, распределяется по платежам; позиции возвращаются на склад.
 * Всё в одной транзакции под блокировкой заказа: если какой-то из возвратов отклонён, не меняется ничего.
 */
export class ReturnOrderItems {
  constructor(
    private readonly orders: OrderRepository,
    private readonly catalog: CatalogGateway,
    private readonly payments: PaymentsGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  execute(actor: Actor, orderId: string, cmd: ReturnOrderItemsCommand): Promise<{ return: OrderReturnDto; order: OrderDto }> {
    // Форму запроса проверяем до обращения к провайдерам.
    const items = parseReturnItems(cmd.items);
    const reason = parseReturnReason(cmd.reason);
    return this.tx.run(async () => {
      const order = await this.orders.findByIdForUpdate(orderId);
      if (!order || !order.isVisibleTo(actor)) throw new OrderNotFoundError(orderId);
      if (!OrderAccessPolicy.canReturnItems(actor, order.region)) throw new OrderReturnForbiddenError(order.id);

      const plan = order.planReturn(items);
      // Номер возврата и сумма части — в ключе идемпотентности у провайдера: повтор после отката не вернёт деньги
      // дважды, а другой возврат по тому же платежу получит свой ключ.
      const sequence = order.returns.length + 1;
      const refunds: RefundReceipt[] = [];
      for (const allocation of plan.allocations) {
        const outcome = await this.payments.refund({
          orderId: order.id,
          paymentId: allocation.paymentId,
          amountKopecks: allocation.amountKopecks,
          currency: order.currency,
          reason,
          requestedBy: actor,
          operation: `return:${order.id}:${sequence}:${allocation.amountKopecks}`,
        });
        if (!outcome.ok) throw new RefundFailedError(order.id, outcome.reason);
        refunds.push({ refundId: outcome.refundId, paymentId: allocation.paymentId, amountKopecks: outcome.amountKopecks, currency: outcome.currency });
      }

      const returnId = this.ids.next();
      order.recordReturn({ returnId, items: plan.items, reason, refunds, now: this.clock.now() });
      await this.catalog.release(plan.items);
      await this.orders.save(order);
      const created = order.returns.find((r) => r.returnId === returnId)!;
      return { return: toOrderReturnDto(order, created), order: toOrderDto(order) };
    });
  }
}
