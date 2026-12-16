import { randomUUID } from 'node:crypto';
import type { Currency } from './validation';

export interface PayPalPaymentCreated {
  id: string;
  state: 'created';
  amount: { total: string; currency: Currency };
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

export async function createPayment(
  amountKopecks: number,
  currency: Currency
): Promise<PayPalPaymentCreated> {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    throw new Error('invalid amount');
  }
  const id = `PAYID-${randomUUID()}`;
  const amount = { total: (amountKopecks / 100).toFixed(2), currency };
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

export interface PayPalRefund {
  id: string;
  status: 'completed' | 'failed';
  amount: { value: string; currency_code: Currency };
  note?: string;
  failureReason?: string;
}

export async function refundCapturedPayment(
  captureId: string,
  amountKopecks: number,
  currency: Currency,
  reason: string
): Promise<PayPalRefund> {
  const amount = { value: (amountKopecks / 100).toFixed(2), currency_code: currency };
  if (!captureId.startsWith('pp_txn_') || amountKopecks <= 0) {
    return { id: '', status: 'failed', amount, failureReason: 'CAPTURE_NOT_FOUND' };
  }
  return { id: `pp_re_${randomUUID()}`, status: 'completed', amount, note: reason };
}