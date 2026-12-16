import { Currency } from '../../../domain/shared/currency';
import { ReturnedPosition } from '../../../domain/payments/refund';

/** Port declared by the orders context; implemented by the payments context. */
export interface RefundOrderRequest {
  readonly orderId: string;
  /** Cancellation reason to carry on the refund. */
  readonly reason: string;
  /** Positions returned to stock together with the refund. */
  readonly returnedItems: readonly ReturnedPosition[];
}

export interface RefundPartRequest {
  readonly orderId: string;
  /** Total amount to refund — computed by the orders context. */
  readonly amountKopecks: number;
  readonly reason: string;
  /** Positions returned to stock together with the refund. */
  readonly returnedItems: readonly ReturnedPosition[];
}

export interface RefundResult {
  readonly refundId: string;
  /** Shared id of the refund operation this record belongs to. */
  readonly groupId: string;
  readonly method: 'card' | 'paypal';
  readonly status: 'succeeded' | 'failed';
  readonly currency: Currency;
  readonly amountKopecks: number;
  readonly reason: string;
  /** Positions returned to stock — carried here so the orders context can restock. */
  readonly returnedItems: readonly ReturnedPosition[];
}

/** Facts about an order's refunds and payments — surfaced to the orders context. */
export interface RefundBalance {
  /** Sum of successful payments (amount actually paid). */
  readonly paidKopecks: number;
  /** Sum of successful refunds so far. */
  readonly refundedKopecks: number;
  /**
   * Per order-item id: total quantity returned across all successful refunds
   * (each refund operation counted once, deduped by group).
   */
  readonly returnedQuantityByItem: Readonly<Record<string, number>>;
}

export interface RefundService {
  /**
   * Refunds every successful payment of the order in full — through the same provider
   * the payment was made with. Returns one RefundResult per refund.
   * An order with no successful payments yields an empty array (no-op).
   * Throws if any refund fails — nothing is persisted on failure.
   */
  refundOrder(command: RefundOrderRequest): Promise<RefundResult[]>;

  /**
   * Refunds `amountKopecks` of the order, split across its successful payments
   * (pro-rata by payment amount). Used for partial refunds of returned positions.
   * Returns one RefundResult per refund; throws if any refund fails.
   */
  refundPart(command: RefundPartRequest): Promise<RefundResult[]>;

  /** Facts about the order's payments and refunds. */
  refundBalance(orderId: string): Promise<RefundBalance>;
}
