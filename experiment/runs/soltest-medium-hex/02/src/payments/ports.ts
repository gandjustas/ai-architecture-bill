import type { PaymentSelection } from './contract';

export type CardCharge = { orderId: string; amountKopecks: number; cardToken: string };
export type PayPalCapture = { orderId: string; amountKopecks: number; approvalId: string };
export type Payment = {
  orderId: string;
  amountKopecks: number;
  method: PaymentSelection['method'];
  reference: string;
};
export type GatewayRefund = { paymentReference: string; amountKopecks: number };
export type Refund = { orderId: string; amountKopecks: number; reference: string };

export interface CardGateway {
  charge(input: CardCharge): Promise<string | null>;
  refund(input: GatewayRefund): Promise<string>;
}

export interface PayPalGateway {
  capture(input: PayPalCapture): Promise<string | null>;
  refund(input: GatewayRefund): Promise<string>;
}

export interface PaymentsRepository {
  insert(payment: Payment): Promise<void>;
  findByOrderId(orderId: string): Promise<Payment | null>;
  insertRefund(refund: Refund): Promise<void>;
}
