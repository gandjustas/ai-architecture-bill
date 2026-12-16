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
