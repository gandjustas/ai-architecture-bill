import { Currency, MinorUnits } from '../../../../shared/domain/money';

/**
 * Port: how the orders context requests a refund (anti-corruption layer).
 * The implementation is bound in the composition root and delegates to the
 * payments context's published interface (RefundApi). The refund is issued
 * in the order's currency.
 */

export type RefundInfo = {
  refundId: string;
  amountMinor: MinorUnits;
  currency: Currency;
  method: 'card' | 'paypal';
};

export interface RefundGateway {
  /**
   * Refunds the successful payment made for the order through the same
   * provider the buyer paid with, attaching the cancellation reason given by
   * the canceler. Throws a DomainError when refund is not possible (no
   * successful payment, already refunded, provider declined) — in that case
   * the caller must not cancel the order.
   */
  refundOrderPayment(orderId: string, reason: string): Promise<RefundInfo>;
}
