import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the orders context for the payments context.
 * Both calls must be made inside one transaction: getPayableOrder locks the order.
 */
export interface PayableOrder {
  orderId: string;
  /** In minor units of `currency`; payment must be made in this currency. */
  amountKopecks: number;
  currency: string;
}

export interface OrderPaymentApi {
  getPayableOrder(orderId: string, actor: Actor): Promise<PayableOrder>;
  markOrderPaid(orderId: string): Promise<void>;
  /** Customer who placed the order, or null if there is no such order. */
  getOrderOwner(orderId: string): Promise<string | null>;
}
