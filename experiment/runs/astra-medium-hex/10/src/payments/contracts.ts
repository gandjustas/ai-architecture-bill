import { Money } from '../shared/money';

export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface OrderPayments {
  refund(orderId: string, reason: string, itemReturn?: { id: string; minorUnits: number }): Promise<Money | null>;
  pay(orderId: string, total: Money, choice: PaymentChoice, installment?: number, requestKey?: string): Promise<number>;
}
