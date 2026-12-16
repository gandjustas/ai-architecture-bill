import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the orders context for the payments context.
 * Both calls must be made inside one transaction: getPayableOrder locks the order.
 */
export interface PayableOrder {
  orderId: string;
  amountKopecks: number;
}

export interface OrderPaymentApi {
  getPayableOrder(orderId: string, actor: Actor): Promise<PayableOrder>;
  markOrderPaid(orderId: string): Promise<void>;
}
