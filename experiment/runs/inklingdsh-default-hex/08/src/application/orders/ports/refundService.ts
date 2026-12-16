import { Currency } from '../../../domain/shared/currency';

/** Port declared by the orders context; implemented by the payments context. */
export interface RefundOrderRequest {
  readonly orderId: string;
  /** Cancellation reason to carry on the refund. */
  readonly reason: string;
}

export interface RefundResult {
  readonly refundId: string;
  readonly method: 'card' | 'paypal';
  readonly status: 'succeeded' | 'failed';
  readonly currency: Currency;
  readonly amountKopecks: number;
  readonly reason: string;
}

export interface RefundService {
  /**
   * Refunds every successful payment of the order — through the same provider
   * the payment was made with. Returns one RefundResult per refund.
   * An order with no successful payments yields an empty array (no-op).
   * Throws if any refund fails — nothing is persisted on failure.
   */
  refundOrder(command: RefundOrderRequest): Promise<RefundResult[]>;
}
