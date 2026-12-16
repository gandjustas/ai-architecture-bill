import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the payments context: refunds every successful payment of an
 * order, each through the provider that was used for it.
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
   * Allowed for the customer who owns the order (self-service cancellation) and for
   * staff with "payments.refund". Support can see payments but cannot refund.
   * Throws CONFLICT if there is nothing to refund or a provider declined a refund.
   */
  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<OrderRefundInfo>;
}
