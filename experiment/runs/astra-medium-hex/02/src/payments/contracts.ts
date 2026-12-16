export type PaymentChoice =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export interface OrderPayments {
  refund(orderId: string): Promise<number>;
  pay(orderId: string, amountKopecks: number, choice: PaymentChoice): Promise<void>;
}
