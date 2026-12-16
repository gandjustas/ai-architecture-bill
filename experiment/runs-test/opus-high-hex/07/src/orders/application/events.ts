import type { IntegrationEvent } from '../../shared/application/events';
import type { Currency } from '../../shared/domain/money';

/** Публикуемые контекстом orders события (published language). */
export const ORDER_CANCELLED = 'orders.order_cancelled' as const;

export interface OrderCancelledPayload {
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly currency: Currency;
  readonly cancelledBy: 'customer' | 'admin';
  /** Причина отмены, указанная отменившим. */
  readonly reason: string;
  /** Был ли заказ оплачен на момент отмены. */
  readonly wasPaid: boolean;
  /** Возврат денег — только если заказ был оплачен; всегда в валюте заказа. */
  readonly refund: {
    readonly refundId: string;
    readonly amountKopecks: number;
    readonly currency: Currency;
    readonly method: string;
  } | null;
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export type OrderCancelled = IntegrationEvent<typeof ORDER_CANCELLED, OrderCancelledPayload>;
