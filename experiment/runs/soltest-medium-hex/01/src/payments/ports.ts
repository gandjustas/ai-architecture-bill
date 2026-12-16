import type { PaymentSelection } from './contract';

export type CardCharge = { orderId: string; amountKopecks: number; cardToken: string };
export type PayPalCapture = { orderId: string; amountKopecks: number; approvalId: string };
export type Payment = {
  orderId: string;
  amountKopecks: number;
  method: PaymentSelection['method'];
  reference: string;
};

export interface CardGateway {
  charge(input: CardCharge): Promise<string | null>;
}

export interface PayPalGateway {
  capture(input: PayPalCapture): Promise<string | null>;
}

export interface PaymentsRepository {
  insert(payment: Payment): Promise<void>;
}
