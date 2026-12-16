import { Money } from '../shared/money';

export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface OrderPayments {
  refund(orderId: string, reason: string): Promise<Money>;
  pay(orderId: string, amount: Money, choice: PaymentChoice): Promise<void>;
}
