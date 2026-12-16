import type { Currency } from '../shared/currency';

export type PaymentSelection =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export type PaymentRequest = PaymentSelection & {
  paymentId: string;
  orderId: string;
  amountMinorUnits: number;
  currency: Currency;
};
export type RefundRequest = { refundId: string; orderId: string; amountMinorUnits: number; reason: string };

export interface PaymentPort {
  charge(input: PaymentRequest): Promise<void>;
  refund(input: RefundRequest): Promise<void>;
}
