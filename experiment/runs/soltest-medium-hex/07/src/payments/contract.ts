import type { Currency } from '../shared/currency';

export type PaymentSelection =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export type PaymentRequest = PaymentSelection & { orderId: string; amountMinorUnits: number; currency: Currency };

export interface PaymentPort {
  charge(input: PaymentRequest): Promise<void>;
  refund(orderId: string, reason: string): Promise<void>;
}
