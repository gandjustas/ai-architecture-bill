import type { Currency, Money } from '../../../shared/money.js';

export interface CardCharge extends Money {
  orderId: string;
  paymentId: string;
  cardToken: string;
}

export type ChargeResult = { approved: true; reference: string } | { approved: false };

export interface CardRefund extends Money {
  chargeReference: string;
  idempotencyKey: string;
  reason: string;
}

export interface CardGateway {
  charge(input: CardCharge): Promise<ChargeResult>;
  refund(input: CardRefund): Promise<{ reference: string }>;
}

export interface CardPayments {
  charge(input: CardCharge): Promise<string>;
}

export type PaymentDetails =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; approvalToken: string };

export interface OrderPaymentRequest extends Money {
  orderId: string;
  paymentId: string;
}

export interface PaymentService {
  pay(order: OrderPaymentRequest, details: PaymentDetails): Promise<string>;
}

export interface PayPalAmount {
  currencyCode: Currency;
  value: string;
}

export interface PayPalCreateOrder {
  intent: 'CAPTURE';
  purchaseUnit: {
    referenceId: string;
    amount: PayPalAmount;
  };
}

export type PayPalCaptureResult =
  | { status: 'COMPLETED'; captureId: string }
  | { status: 'DECLINED' };

export interface PayPalRefundOptions {
  requestId: string;
  amount: PayPalAmount;
  reason: string;
}

export interface PayPalOrdersApi {
  createOrder(input: PayPalCreateOrder): Promise<{ id: string }>;
  captureOrder(paypalOrderId: string, approvalToken: string): Promise<PayPalCaptureResult>;
  refundCapture(captureId: string, options: PayPalRefundOptions): Promise<{ refundId: string }>;
}

export interface RefundPaymentRequest extends OrderPaymentRequest {
  method: PaymentDetails['method'];
  paymentReference: string;
  reason: string;
  returnId?: string;
}

export interface PaymentRefunds {
  refund(input: RefundPaymentRequest): Promise<string>;
}

export interface PaymentSummary extends Money {
  paymentId: string;
  orderId: string;
  method: PaymentDetails['method'];
  paymentReference: string;
  refundReference: string | null;
  refundReason: string | null;
  refundedMinor: number;
  status: 'paid' | 'partially_refunded' | 'refunded';
}

export interface PaymentReader {
  listPayments(region: string): Promise<PaymentSummary[]>;
}
