export interface CardCharge {
  orderId: string;
  amountKopecks: number;
  cardToken: string;
}

export type ChargeResult = { approved: true; reference: string } | { approved: false };

export interface CardRefund {
  chargeReference: string;
  amountKopecks: number;
  idempotencyKey: string;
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

export interface OrderPaymentRequest {
  orderId: string;
  amountKopecks: number;
}

export interface PaymentService {
  pay(order: OrderPaymentRequest, details: PaymentDetails): Promise<string>;
}

export interface PayPalCreateOrder {
  intent: 'CAPTURE';
  purchaseUnit: {
    referenceId: string;
    amount: { currencyCode: 'RUB'; value: string };
  };
}

export type PayPalCaptureResult =
  | { status: 'COMPLETED'; captureId: string }
  | { status: 'DECLINED' };

export interface PayPalOrdersApi {
  createOrder(input: PayPalCreateOrder): Promise<{ id: string }>;
  captureOrder(paypalOrderId: string, approvalToken: string): Promise<PayPalCaptureResult>;
  refundCapture(captureId: string, options: { requestId: string }): Promise<{ refundId: string }>;
}

export interface RefundPaymentRequest extends OrderPaymentRequest {
  method: PaymentDetails['method'];
  paymentReference: string;
}

export interface PaymentRefunds {
  refund(input: RefundPaymentRequest): Promise<string>;
}
