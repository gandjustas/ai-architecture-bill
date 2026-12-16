import { randomUUID } from 'crypto';

export interface PaypalCreateResult {
  paypalPaymentId: string;
  approvalUrl: string;
}

export interface PaypalExecuteResult {
  status: 'approved' | 'declined';
}

export async function createPayment(request: {
  amountKopecks: number;
  orderId: number;
}): Promise<PaypalCreateResult> {
  const paypalPaymentId = `PAYID-${randomUUID()}`;
  return {
    paypalPaymentId,
    approvalUrl: `https://paypal.stub.local/approve?paymentId=${paypalPaymentId}&order=${request.orderId}&amount=${request.amountKopecks}`,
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
