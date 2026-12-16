import { Currency } from '../../../domain/shared/currency';

/** Port declared by the orders context; implemented by the payments context. */
export interface RefundOrderRequest {
  readonly orderId: string;
  readonly amountKopecks: number;
  /** Cancellation reason to carry on the refund. */
  readonly reason: string;
}

export interface RefundResult {
  readonly refundId: string;
  readonly method: 'card' | 'paypal';
  readonly status: 'succeeded' | 'failed';
  readonly currency: Currency;
  readonly reason: string;
}

export interface RefundService {
  /**
   * Refunds the whole order via the same provider the order was paid with.
   * Throws if the order has no succeeded payment (or refund fails).
   */
  refundOrder(command: RefundOrderRequest): Promise<RefundResult>;
}
