/**
 * PayPal gateway stub (a separate API from the card gateway).
 *
 * Mimics a simplified PayPal Payments API:
 *  - the request contains the payer email and the amount;
 *  - the response contains a paymentId and a status ("COMPLETED");
 *  - payer emails starting with "decline" are always rejected (for testing);
 *  - any other valid-looking email succeeds.
 */

import crypto from 'node:crypto';
import { Currency, isCurrency } from '../currency';

export interface PayPalPaymentRequest {
  orderId: number;
  amountCents: number;
  currency: Currency;
  payerEmail: string;
}

export interface PayPalPaymentResponse {
  success: boolean;
  paymentId?: string;
  status?: string;
  currency?: Currency;
  error?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function createPayPalPayment(
  request: PayPalPaymentRequest,
): Promise<PayPalPaymentResponse> {
  if (!Number.isInteger(request.amountCents) || request.amountCents < 0) {
    return { success: false, error: 'Invalid payment amount' };
  }
  if (!isCurrency(request.currency)) {
    return { success: false, error: `Unsupported currency: ${String(request.currency)}` };
  }

  // Simulate PayPal API latency.
  await delay(250);

  const email = String(request.payerEmail ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) {
    return { success: false, error: 'Invalid PayPal payer email' };
  }
  if (email.startsWith('decline')) {
    return { success: false, error: 'Payment rejected by PayPal' };
  }

  return {
    success: true,
    paymentId: `PAY-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
    status: 'COMPLETED',
    currency: request.currency,
  };
}

export interface PayPalRefundResult {
  success: boolean;
  refundId?: string;
  status?: string;
  currency?: Currency;
  reason?: string;
  error?: string;
}

/**
 * PayPal refund stub: creates a refund for a completed payment.
 * The refund is issued in the order's currency and carries the cancellation
 * reason provided by the person who cancels the order.
 */
export async function refundPayPalPayment(
  orderId: number,
  amountCents: number,
  currency: Currency,
  reason: string,
): Promise<PayPalRefundResult> {
  await delay(250);

  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { success: false, error: 'Invalid refund amount' };
  }
  if (!isCurrency(currency)) {
    return { success: false, error: `Unsupported currency: ${String(currency)}` };
  }
  if (!reason) {
    return { success: false, error: 'Refund reason is required' };
  }

  return {
    success: true,
    refundId: `REFUND-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
    status: 'REFUNDED',
    currency,
    reason,
  };
}