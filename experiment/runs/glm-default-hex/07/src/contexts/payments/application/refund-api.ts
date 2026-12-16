import { Currency, MinorUnits } from '../../../shared/domain/money';
import { PaymentMethod } from '../../domain/payment';

export type RefundOutcome = {
  refundId: string;
  /** Refunded amount in the order (== payment) currency. */
  amountMinor: MinorUnits;
  currency: Currency;
  method: PaymentMethod;
};

/**
 * Published interface of the payments context: refunds the successful payment
 * made for an order through the same provider the buyer paid with, in the
 * order's currency, attaching the cancellation reason given by the canceler.
 * Other contexts depend only on this contract, never on payments internals.
 */
export interface RefundApi {
  /**
   * Throws ConflictError-derived errors when there is nothing to refund,
   * a refund already exists/is in progress, or the provider declines.
   */
  refundOrderPayment(orderId: string, reason: string): Promise<RefundOutcome>;
}
