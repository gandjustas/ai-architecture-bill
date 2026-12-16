import { randomUUID } from 'crypto';
import { Currency } from '../types';

export interface PaypalCreateResult {
  paypalPaymentId: string;
  approvalUrl: string;
}

export interface PaypalExecuteResult {
  status: 'approved' | 'declined';
}

export async function createPayment(request: {
  amountKopecks: number;
  currency: Currency;
  orderId: number;
}): Promise<PaypalCreateResult> {
  const paypalPaymentId = `PAYID-${randomUUID()}`;
  return {
    paypalPaymentId,
    approvalUrl: `https://paypal.stub.local/approve?paymentId=${paypalPaymentId}&order=${request.orderId}&amount=${request.amountKopecks}&currency=${request.currency}`,
  };
}

// Заглушка: payer_id PAYER_DECLINED всегда отклоняется, любой другой подтверждает оплату.
export async function executePayment(request: {
  paypalPaymentId: string;
  payerId: string;
}): Promise<PaypalExecuteResult> {
  return {
    status: request.payerId === 'PAYER_DECLINED' ? 'declined' : 'approved',
  };
}

export interface PaypalRefundResult {
  status: 'succeeded' | 'failed';
  refundId: string;
}

// Заглушка: возврат PayPal всегда успешен.
export async function refundPayment(request: {
  paypalPaymentId: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
}): Promise<PaypalRefundResult> {
  return {
    status: 'succeeded',
    refundId: `REFUND-${randomUUID()}`,
  };
}
