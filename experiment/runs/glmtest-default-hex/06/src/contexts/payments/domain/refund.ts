import { PaymentMethod } from './payment';
import { Currency } from '../../../shared/money';

export type RefundStatus = 'succeeded' | 'failed';

/** A refund of a successful payment, made through the same provider and in the same currency. */
export interface Refund {
  id: string;
  orderId: string;
  paymentId: string;
  method: PaymentMethod;
  status: RefundStatus;
  /** Amount in minor units of the refund currency (the payment currency). */
  amountMinorUnits: number;
  currency: Currency;
  /** Gateway's external reference for the refund operation. */
  reference: string | null;
  failureReason: string | null;
  /** Why the order was cancelled (provided by whoever cancelled it). */
  reason: string | null;
  createdAt: Date;
}
