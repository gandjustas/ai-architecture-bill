import type { TransactionHandle } from '../../../shared/transaction.js';
import type { Currency } from '../../../shared/currency.js';

/** Summary of a refund created for an order — self-contained so the orders
 *  context never imports the payments domain. */
export interface RefundSummary {
  id: string;
  paymentId: string;
  /** Provider the refund went through (same provider that was used to pay). */
  method: 'card' | 'paypal';
  amountKopecks: number;
  /** Currency the refund was issued in — the order's currency. */
  currency: Currency;
  providerRef: string | null;
  /** Cancellation reason passed by the caller. */
  reason: string | null;
}

/** Orders-context port: the orders context never talks to gateways itself.
 *  Implemented in the payments context (payments own the gateways). */
export interface RefundService {
  /** Refund every succeeded payment that was used to pay the order — through
   *  the provider used to pay. Returns one summary per succeeded payment (in
   *  the order they were paid); an empty array when there is nothing to refund.
   *  Throws when a refund cannot be created — before any persistence happens. */
  execute(orderId: string, reason: string | null, exec?: TransactionHandle): Promise<RefundSummary[]>;
}
