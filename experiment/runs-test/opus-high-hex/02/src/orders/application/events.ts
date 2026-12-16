import type { IntegrationEvent } from '../../shared/application/events';

/** Публикуемые контекстом orders события (published language). */
export const ORDER_CANCELLED = 'orders.order_cancelled' as const;

export interface OrderCancelledPayload {
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly cancelledBy: 'customer' | 'admin';
  /** Был ли заказ оплачен на момент отмены. */
  readonly wasPaid: boolean;
  /** Возврат денег — только если заказ был оплачен. */
  readonly refund: { readonly refundId: string; readonly amountKopecks: number; readonly method: string } | null;
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export type OrderCancelled = IntegrationEvent<typeof ORDER_CANCELLED, OrderCancelledPayload>;
