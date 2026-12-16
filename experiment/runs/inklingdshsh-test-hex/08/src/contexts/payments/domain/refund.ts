import type { PaymentMethod } from './payment.js';
import type { Currency } from '../../../shared/currency.js';

export const REFUND_STATUSES = ['succeeded', 'failed'] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export interface Refund {
  id: string;
  orderId: string;
  /** The payment that was refunded. */
  paymentId: string;
  /** The provider the refund went through (same as the payment). */
  method: PaymentMethod;
  amountKopecks: number;
  /** Currency the refund was issued in — the payment's currency. */
  currency: Currency;
  status: RefundStatus;
  /** Reference returned by the provider (card refund id / PayPal refund id). */
  providerRef: string | null;
  /** Cancelling party's reason for the refund (passed by the caller). */
  reason: string | null;
  createdAt: Date;
}
