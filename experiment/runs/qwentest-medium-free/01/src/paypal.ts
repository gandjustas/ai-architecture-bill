import { randomUUID } from 'node:crypto';

export interface PayPalPaymentCreated {
  id: string;
  state: 'created';
  amount: { total: string; currency: 'RUB' };
  approveUrl: string;
}

export interface PayPalExecution {
  state: 'approved' | 'failed';
  transactionId?: string;
  failureReason?: string;
}

// Stub PayPal API: two-step create/execute flow with decimal string amounts,
// unlike the card gateway's single charge call with kopecks.
const createdPayments = new Map<string, { amountTotal: string }>();

export async function createPayment(amountKopecks: number): Promise<PayPalPaymentCreated> {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    throw new Error('invalid amount');
  }
  const id = `PAYID-${randomUUID()}`;
  const amount = { total: (amountKopecks / 100).toFixed(2), currency: 'RUB' as const };
  createdPayments.set(id, { amountTotal: amount.total });
  return {
    id,
    state: 'created',
    amount,
    approveUrl: `https://stub.paypal.test/approve/${id}`,
  };
}

export async function executePayment(
  paymentId: string,
  payerEmail: string
): Promise<PayPalExecution> {
  const payment = createdPayments.get(paymentId);
  if (!payment) {
    return { state: 'failed', failureReason: 'PAYMENT_NOT_FOUND' };
  }
  createdPayments.delete(paymentId);
  if (payerEmail.toLowerCase() === 'decline@paypal.test') {
    return { state: 'failed', failureReason: 'INSTRUMENT_DECLINED' };
  }
  return { state: 'approved', transactionId: `pp_txn_${randomUUID()}` };
}