export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface OrderPayments {
  pay(orderId: string, amountKopecks: number, choice: PaymentChoice): Promise<void>;
}
