export interface CardCharge {
  orderId: string;
  amountKopecks: number;
  cardToken: string;
}

export type ChargeResult = { approved: true; reference: string } | { approved: false };

export interface CardGateway {
  charge(input: CardCharge): Promise<ChargeResult>;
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
}
