import type { Currency } from '../shared';
import type { Actor } from '../users/api';

export type PaymentSummary = {
  paymentId: string;
  orderId: string;
  method: PaymentChoice['method'];
  amount: number;
  currency: Currency;
  paidAt: Date;
  refundedAt: Date | null;
  refundReason: string | null;
  refundedAmount: number;
  refunds: Array<{ amount: number; reason: string | null; refundedAt: string }>;
};

export interface PaymentHistory {
  list(actor: Actor): Promise<PaymentSummary[]>;
}

export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface Payments {
  pay(orderId: string, amount: number, currency: Currency, choice: PaymentChoice): Promise<void>;
  refund(orderId: string, reason: string, amount: number): Promise<void>;
}
