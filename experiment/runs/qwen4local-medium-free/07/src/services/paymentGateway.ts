import { Currency, isCurrency } from '../currency';

/**
 * Payment gateway stub.
 *
 * Simulates a card payment. The amount is charged in the order's currency:
 *  - card number must be 16 digits (spaces/dashes are ignored);
 *  - card numbers ending in "0002" are always declined (for testing);
 *  - any other valid-looking card succeeds.
 */

export interface CardData {
  number?: unknown;
  expiry?: unknown;
  cvv?: unknown;
}

export interface PaymentResult {
  success: boolean;
  transactionId?: string;
  error?: string;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function processCardPayment(
  orderId: number,
  amountCents: number,
  currency: Currency,
  card?: CardData,
): Promise<PaymentResult> {
  if (!Number.isInteger(amountCents) || amountCents < 0) {
    return { success: false, error: 'Invalid payment amount' };
  }
  if (!isCurrency(currency)) {
    return { success: false, error: `Unsupported currency: ${String(currency)}` };
  }

  // Simulate gateway latency.
  await delay(200);

  const number = String(card?.number ?? '').replace(/[\s-]/g, '');
  if (!/^\d{16}$/.test(number)) {
    return { success: false, error: 'Card number must contain 16 digits' };
  }
  if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(String(card?.expiry ?? ''))) {
    return { success: false, error: 'Card expiry must be in MM/YY format' };
  }
  if (!/^\d{3,4}$/.test(String(card?.cvv ?? ''))) {
    return { success: false, error: 'Invalid CVV' };
  }
  if (number.endsWith('0002')) {
    return { success: false, error: 'Payment declined by the issuing bank' };
  }

  return {
    success: true,
    transactionId: `txn_${orderId}_${Date.now()}`,
  };
}

export interface RefundResult {
  success: boolean;
  refundId?: string;
  currency?: Currency;
  reason?: string;
  error?: string;
}

/**
 * Refund stub for card payments: reverses a previously captured payment.
 * The refund is issued in the order's currency and carries the cancellation
 * reason provided by the person who cancels the order.
 */
export async function refundCardPayment(
  orderId: number,
  amountCents: number,
  currency: Currency,
  reason: string,
): Promise<RefundResult> {
  await delay(200);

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
    refundId: `ref_${orderId}_${Date.now()}`,
    currency,
    reason,
  };
}