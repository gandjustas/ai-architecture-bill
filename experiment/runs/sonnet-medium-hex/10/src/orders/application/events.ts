import { Currency } from '../../shared/domain/currency';
import { DomainEvent } from '../../shared/domain/ports';

/** Публичное событие контекста orders. */
export const ORDER_CANCELLED = 'orders.order-cancelled';
export interface OrderCancelled extends DomainEvent {
  type: typeof ORDER_CANCELLED;
  orderId: string;
  userId: string;
  /** Заказ был оплачен на момент отмены — нужен возврат средств. */
  wasPaid: boolean;
  amountKopecks: number;
  /** Причина отмены, указанная инициатором. */
  reason: string;
}

/** Возврат части позиций без отмены заказа: payments возвращает деньги, склад уже пополнен. */
export const ORDER_ITEMS_RETURNED = 'orders.items-returned';
export interface OrderItemsReturned extends DomainEvent {
  type: typeof ORDER_ITEMS_RETURNED;
  orderId: string;
  userId: string;
  /** Сумма к возврату с учётом скидки заказа. */
  amountKopecks: number;
  currency: Currency;
  reason: string;
}
