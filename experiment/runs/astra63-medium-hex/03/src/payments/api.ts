import type { Currency } from '../shared';

export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface Payments {
  pay(orderId: string, amount: number, currency: Currency, choice: PaymentChoice): Promise<void>;
  refund(orderId: string): Promise<void>;
}
