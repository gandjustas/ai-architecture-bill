import type { IntegrationEvent } from '../../shared/application/events';
import type { Currency } from '../../shared/domain/money';

/** Публикуемые контекстом orders события (published language). */
export const ORDER_CANCELLED = 'orders.order_cancelled' as const;

export interface OrderCancelledPayload {
  readonly orderId: string;
  readonly customerId: string;
  readonly totalKopecks: number;
  readonly currency: Currency;
  /** customer — сам покупатель; staff — менеджер или администратор региона заказа. */
  readonly cancelledBy: 'customer' | 'staff';
  /** Причина отмены, указанная отменившим. */
  readonly reason: string;
  /** Был ли заказ полностью оплачен на момент отмены. */
  readonly wasPaid: boolean;
  /** Сколько было оплачено (в том числе частично) на момент отмены. */
  readonly paidKopecks: number;
  /** Возвраты всех успешных платежей (по одному на платёж); всегда в валюте заказа. Пусто — платежей не было. */
  readonly refunds: readonly {
    readonly refundId: string;
    readonly paymentId: string;
    readonly amountKopecks: number;
    readonly currency: Currency;
    readonly method: string;
  }[];
  readonly items: readonly { readonly productName: string; readonly quantity: number }[];
}

export type OrderCancelled = IntegrationEvent<typeof ORDER_CANCELLED, OrderCancelledPayload>;
