export type PaymentSelection =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalId: string };

export type PaymentRequest = PaymentSelection & { orderId: string; amountKopecks: number };

export interface PaymentPort {
  charge(input: PaymentRequest): Promise<void>;
  refund(orderId: string): Promise<void>;
}
