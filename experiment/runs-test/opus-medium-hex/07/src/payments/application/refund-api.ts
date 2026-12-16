import { Actor } from '../../shared/domain/actor';

/**
 * Published interface of the payments context: refunds the money paid for an order
 * through the same provider that was used for the payment.
 */
export interface RefundInfo {
  refundId: string;
  paymentId: string;
  method: string;
  amountKopecks: number;
  currency: string;
  reason: string;
}

export interface RefundApi {
  /** Throws CONFLICT if there is nothing to refund or the provider declined the refund. */
  /**
   * Allowed for the customer who owns the order (self-service cancellation) and for
   * staff with "payments.refund". Support can see payments but cannot refund.
   */
  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<RefundInfo>;
}
