import type { Currency } from '../shared/currency';
import type { PaymentSelection } from './contract';

type PaymentAmount = { amountMinorUnits: number; currency: Currency };
export type CardCharge = PaymentAmount & { paymentId: string; cardToken: string };
export type PayPalCapture = PaymentAmount & { paymentId: string; approvalId: string };
export type Payment = PaymentAmount & { id: string; orderId: string; method: PaymentSelection['method']; reference: string };
export type GatewayRefund = PaymentAmount & { paymentReference: string; reason: string };
export type Refund = PaymentAmount & { paymentId: string; orderId: string; reference: string; reason: string };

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
  listForOrders(orderIds: string[]): Promise<Payment[]>;
  listByOrderId(orderId: string): Promise<Payment[]>;
  insertRefund(refund: Refund): Promise<void>;
}
