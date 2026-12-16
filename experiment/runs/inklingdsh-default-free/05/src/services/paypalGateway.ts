import crypto from 'crypto';
import { CURRENCIES } from '../types';

/**
 * Stub PayPal gateway. NOT a real PSP.
 *
 * Mirrors PayPal's REST API shape (create order -> buyer approves -> capture),
 * but is deterministic and runs in-process. The state machine is:
 *
 *   createPaypalOrder() -> approvePaypalOrder() -> capturePaypalOrder()
 *
 * States: CREATED -> APPROVED -> COMPLETED (or DECLINED at the approve step).
 *
 * Deterministic rules (so it can be tested and demoed):
 *  - amountKopecks must be a positive safe integer
 *  - currency must be one of: RUB, USD, EUR (default RUB)
 *  - payerEmail must be a valid email
 *  - payerEmail "declined@example.com" declines at the approve step
 *    ("buyer_declined_payment")
 *  - everything else proceeds to a COMPLETED capture
 *
 * Monetary values are stored in kopecks; the API exposes `amountKopecks`.
 */

export type PaypalOrderStatus = 'CREATED' | 'APPROVED' | 'COMPLETED' | 'DECLINED';

export interface PaypalStubOrder {
  id: string;
  status: PaypalOrderStatus;
  amountKopecks: number;
  currency: string;
  payerEmail: string;
}

export interface PaypalResult {
  success: boolean;
  /** Present on success — opaque id from the (stub) gateway. */
  transactionId?: string;
  /** Present on failure — machine-readable reason. */
  error?: string;
  /** PayPal (stub) order id, present when one was created. */
  paypalOrderId?: string;
}

export interface CreatePaypalOrderInput {
  amountKopecks: number;
  currency?: string;
  payerEmail: string;
}

// In-memory store of stub orders (a real gateway would keep this server-side).
const stubOrders = new Map<string, PaypalStubOrder>();

/** Test account that always declines at the approve step. */
const DECLINED_EMAIL = 'declined@example.com';

function isValidEmail(email: string): boolean {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function rubToString(amountKopecks: number): string {
  const rubles = Math.floor(amountKopecks / 100);
  const kopecks = amountKopecks % 100;
  return `${rubles}.${String(kopecks).padStart(2, '0')}`;
}

export async function createPaypalOrder(input: CreatePaypalOrderInput): Promise<{
  order?: PaypalStubOrder;
  error?: string;
}> {
  if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
    return { error: 'invalid_amount' };
  }
  const currency = (input.currency ?? 'RUB').trim().toUpperCase();
  if (!(CURRENCIES as readonly string[]).includes(currency)) {
    return { error: 'invalid_currency' };
  }
  const payerEmail = typeof input.payerEmail === 'string' ? input.payerEmail.trim().toLowerCase() : '';
  if (!isValidEmail(payerEmail)) {
    return { error: 'invalid_payer_email' };
  }

  const order: PaypalStubOrder = {
    id: `paypal_order_${crypto.randomUUID()}`,
    status: 'CREATED',
    amountKopecks: input.amountKopecks,
    currency,
    payerEmail,
  };
  stubOrders.set(order.id, order);

  console.log(`[paypal-stub] create order ${order.id} amount=${rubToString(input.amountKopecks)} ${currency} payer=${payerEmail}`);
  return { order };
}

export async function approvePaypalOrder(
  paypalOrderId: string,
  payerEmail: string
): Promise<{ order?: PaypalStubOrder; error?: string }> {
  const order = stubOrders.get(paypalOrderId);
  if (!order) {
    return { error: 'unknown_paypal_order' };
  }
  const email = typeof payerEmail === 'string' ? payerEmail.trim().toLowerCase() : '';
  if (order.payerEmail !== email) {
    return { error: 'payer_email_mismatch' };
  }
  if (order.status !== 'CREATED') {
    return { error: `invalid_state_${order.status.toLowerCase()}` };
  }

  // Deterministic declined test account.
  if (order.payerEmail === DECLINED_EMAIL) {
    order.status = 'DECLINED';
    return { error: 'buyer_declined_payment' };
  }

  order.status = 'APPROVED';
  console.log(`[paypal-stub] approve order ${order.id}`);
  return { order };
}

export async function capturePaypalOrder(paypalOrderId: string): Promise<{
  order?: PaypalStubOrder;
  captureId?: string;
  error?: string;
}> {
  const order = stubOrders.get(paypalOrderId);
  if (!order) {
    return { error: 'unknown_paypal_order' };
  }
  if (order.status !== 'APPROVED') {
    return { error: `invalid_state_${order.status.toLowerCase()}` };
  }

  const captureId = `paypal_capture_${crypto.randomUUID()}`;
  order.status = 'COMPLETED';
  console.log(`[paypal-stub] capture order ${order.id} -> ${captureId}`);
  return { order, captureId };
}

/**
 * Orchestrates the full PayPal flow: create -> approve -> capture.
 * Throws no exceptions — every failure is returned as { success: false, error }.
 */
export async function payViaPaypal(input: {
  amountKopecks: number;
  payerEmail: string;
  currency?: string;
}): Promise<PaypalResult> {
  const { order, error: createError } = await createPaypalOrder(input);
  if (!order) {
    return { success: false, error: createError };
  }

  const { error: approveError } = await approvePaypalOrder(order.id, input.payerEmail);
  if (approveError) {
    return { success: false, error: approveError, paypalOrderId: order.id };
  }

  const { captureId, error: captureError } = await capturePaypalOrder(order.id);
  if (captureError) {
    return { success: false, error: captureError, paypalOrderId: order.id };
  }

  return { success: true, transactionId: captureId, paypalOrderId: order.id };
}

/**
 * PayPal refund — deterministic stub.
 *  - captureId must be a well-formed capture id ("paypal_capture_...") and amount > 0
 *  - any capture id containing "decline" always fails ("refund_declined")
 *  - otherwise the refund succeeds with a new "paypal_refund_..." id
 */
export async function refundPaypalCapture(input: {
  captureId: string;
  amountKopecks: number;
  currency?: string;
}): Promise<{ success: boolean; transactionId?: string; error?: string }> {
  if (input.currency !== undefined) {
    const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
    if (!(CURRENCIES as readonly string[]).includes(currency)) {
      return { success: false, error: 'invalid_currency' };
    }
  }
  const captureId = typeof input.captureId === 'string' ? input.captureId.trim() : '';
  if (!/^paypal_capture_[A-Za-z0-9_-]+$/.test(captureId)) {
    return { success: false, error: 'unknown_transaction' };
  }
  if (!Number.isSafeInteger(input.amountKopecks) || input.amountKopecks <= 0) {
    return { success: false, error: 'invalid_amount' };
  }

  if (captureId.toLowerCase().includes('decline')) {
    return { success: false, error: 'refund_declined' };
  }

  const refundId = `paypal_refund_${crypto.randomUUID()}`;
  console.log(`[paypal-stub] refund capture ${captureId} -> ${refundId}`);
  return { success: true, transactionId: refundId };
}
