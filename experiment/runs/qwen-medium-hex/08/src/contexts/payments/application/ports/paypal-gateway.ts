export interface PayPalCreatePaymentRequest {
  /** Major currency units formatted like "123.45", as the PayPal API expects. */
  amount: string;
  currency: string;
  description: string;
}

export interface PayPalCreatedPayment {
  paypalPaymentId: string;
  approvalUrl: string;
}

export interface PayPalExecuteResult {
  approved: boolean;
  saleId?: string;
  declineReason?: string;
}

export interface PayPalRefundRequest {
  saleId: string;
  amount: string;
  currency: string;
}

export interface PayPalRefundResult {
  approved: boolean;
  declineReason?: string;
}

export interface PayPalGateway {
  createPayment(request: PayPalCreatePaymentRequest): Promise<PayPalCreatedPayment>;
  executePayment(paypalPaymentId: string, payerId: string): Promise<PayPalExecuteResult>;
  refundPayment(request: PayPalRefundRequest): Promise<PayPalRefundResult>;
}
