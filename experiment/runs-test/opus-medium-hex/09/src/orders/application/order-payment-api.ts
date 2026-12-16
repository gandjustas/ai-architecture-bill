import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the orders context for the payments context.
 * Both calls must be made inside one transaction: getPayableOrder locks the order.
 */
export interface PayableOrder {
  orderId: string;
  /** All amounts are in minor units of `currency`; payments must be made in this currency. */
  totalKopecks: number;
  paidKopecks: number;
  /** Outstanding amount: a payment may not exceed it (no overpayment). */
  remainingKopecks: number;
  currency: string;
}

export interface OrderPaymentApi {
  getPayableOrder(orderId: string, actor: Actor): Promise<PayableOrder>;
  /** Registers a successful (possibly partial) payment. Rejects overpayment. */
  recordPayment(orderId: string, amountKopecks: number): Promise<{ fullyPaid: boolean }>;
  /** Owner and delivery region of the order, or null if there is no such order. */
  getOrderAccess(orderId: string): Promise<{ customerId: string; region: string | null } | null>;
  /** Ids of orders delivered to the region. */
  listOrderIdsInRegion(region: string): Promise<string[]>;
}
