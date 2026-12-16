import { Currency, MinorUnits } from '../../../shared/domain/money';
import { PaymentMethod } from '../../domain/payment';

export type RefundPart = {
  refundId: string;
  paymentId: string;
  method: PaymentMethod;
  amountMinor: MinorUnits;
};

export type RefundOutcome = {
  /** Total refunded across all the order's successful payments. */
  totalMinor: MinorUnits;
  currency: Currency;
  refunds: RefundPart[];
};

/**
 * Published interface of the payments context: refunds ALL successful
 * payments made for an order, each through the same provider it was made
 * with, in the order's currency, attaching the cancellation reason given by
 * the canceler. Other contexts depend only on this contract, never on
 * payments internals.
 */
export interface RefundApi {
  /**
   * Throws ConflictError-derived errors when there is nothing to refund,
   * a refund is already in progress, or the provider declines.
   */
  refundOrderPayment(orderId: string, reason: string): Promise<RefundOutcome>;

  /**
   * Refunds a specific amount across the order's successful payments (oldest
   * first), each via its own provider; the total refunded for the order can
   * never exceed the total paid.
   */
  refundAmount(orderId: string, amountMinor: MinorUnits, reason: string): Promise<RefundOutcome>;
}
