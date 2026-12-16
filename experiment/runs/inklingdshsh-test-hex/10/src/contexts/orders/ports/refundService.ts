import type { TransactionHandle } from '../../../shared/transaction.js';
import type { Currency } from '../../../shared/currency.js';

/** Self-contained item-level refund breakdown — the orders context never
 *  imports the payments domain. */
export interface RefundItemSummary {
  productId: string;
  quantity: number;
}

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
  /** Reason passed by the caller. */
  reason: string | null;
  /** Items returned to stock by the refund operation (null for legacy rows
   *  that predate item tracking). */
  items: RefundItemSummary[] | null;
}

/** Orders-context port: the orders context never talks to gateways itself.
 *  Implemented in the payments context (payments own the gateways). */
export interface RefundService {
  /** Refund every remaining payment of the order — the cancellation path.
   *  `items` is the breakdown of items returned to stock (may be empty when the
   *  order's items were already fully returned by prior refunds). Returns one
   *  summary per payment that had money to return; an empty array when there is
   *  nothing to refund. Throws when a refund cannot be created — before any
   *  persistence happens. */
  execute(orderId: string, items: RefundItemSummary[], reason: string | null, exec?: TransactionHandle): Promise<RefundSummary[]>;

  /** Refund a single partial amount — distributed across the remaining
   *  succeeded payments. `items` is the breakdown of items returned to stock.
   *  Throws when the requested amount exceeds the remaining refundable balance
   *  or a refund cannot be created. */
  executePartial(orderId: string, items: RefundItemSummary[], amountKopecks: number, reason: string | null, exec?: TransactionHandle): Promise<RefundSummary[]>;

  /** All refunds recorded for the order. */
  findByOrderId(orderId: string, exec?: TransactionHandle): Promise<RefundSummary[]>;
}
