import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Port: how the orders context requests a refund (anti-corruption layer).
 * The implementation is bound in the composition root and delegates to the
 * payments context's published interface (RefundApi). ALL successful
 * payments of the order are refunded (each through its own provider), in the
 * order's currency.
 */

export type RefundPart = {
  refundId: string;
  paymentId: string;
  method: 'card' | 'paypal';
  amountMinor: MinorUnits;
};

export type RefundInfo = {
  /** Total refunded across all the order's successful payments. */
  totalMinor: MinorUnits;
  currency: Currency;
  refunds: RefundPart[];
};

export interface RefundGateway {
  /**
   * Refunds all successful payments made for the order, attaching the
   * cancellation reason given by the canceler. Throws a DomainError when
   * refund is not possible (no successful payments, refund in progress,
   * provider declined) — in that case the caller must not cancel the order.
   */
  refundOrderPayment(orderId: string, reason: string): Promise<RefundInfo>;
}
