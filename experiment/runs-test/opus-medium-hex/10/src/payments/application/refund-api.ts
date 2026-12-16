import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the payments context: returns money of an order through the
 * providers of its successful payments (the whole rest of it, or a given amount).
 */
export interface RefundInfo {
  refundId: string;
  paymentId: string;
  method: string;
  amountKopecks: number;
  currency: string;
  reason: string;
}

export interface OrderRefundInfo {
  refunds: RefundInfo[];
  totalKopecks: number;
  currency: string;
  reason: string;
}

export interface RefundApi {
  /**
   * Returns everything not yet refunded of every successful payment of the order.
   * Allowed for the customer who owns the order (self-service cancellation) and for
   * staff with "payments.refund" in the order's region. Support can see payments but cannot refund.
   * Throws CONFLICT if there is nothing to refund or a provider declined a refund.
   */
  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<OrderRefundInfo>;

  /**
   * Returns `amountKopecks` of the order's money, spread over its successful payments
   * (oldest first, each up to what is left of it). Staff with "payments.refund" in the
   * order's region only. Throws BUSINESS_RULE if the amount exceeds what is left to refund.
   */
  refundAmount(orderId: string, amountKopecks: number, reason: string, requestedBy: Actor): Promise<OrderRefundInfo>;
}
