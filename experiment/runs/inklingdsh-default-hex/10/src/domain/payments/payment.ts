import { ValidationError } from '../shared/errors';
import { Currency, isCurrency } from '../shared/currency';

export type PaymentStatus = 'pending' | 'succeeded' | 'failed';

/** Supported payment methods. */
export type PaymentMethod = 'card' | 'paypal';

export interface Payment {
  readonly id: string;
  readonly orderId: string;
  /** Amount in minor units (kopecks/cents). */
  readonly amountKopecks: number;
  /** Currency the payment is denominated in — the order's currency. */
  readonly currency: Currency;
  readonly method: PaymentMethod;
  readonly status: PaymentStatus;
  readonly transactionId: string | null;
  /** Approval URL for redirect-based methods (e.g. PayPal), null for card. */
  readonly approvalUrl: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export function createPayment(input: {
  id: string;
  orderId: string;
  amountKopecks: number;
  method: PaymentMethod;
  currency: Currency;
  approvalUrl?: string;
  createdAt?: Date;
}): Payment {
  if (!input.id) throw new ValidationError('Payment id is required');
  if (!input.orderId) throw new ValidationError('Payment orderId is required');
  if (!Number.isInteger(input.amountKopecks) || input.amountKopecks < 0) {
    throw new ValidationError('Payment amount must be a non-negative integer (kopecks)');
  }
  if (input.method !== 'card' && input.method !== 'paypal') {
    throw new ValidationError(`Unsupported payment method: ${input.method}`);
  }
  if (!isCurrency(input.currency)) {
    throw new ValidationError(`Unsupported currency: ${input.currency}`);
  }
  const now = input.createdAt ?? new Date();
  return {
    id: input.id,
    orderId: input.orderId,
    amountKopecks: input.amountKopecks,
    currency: input.currency,
    method: input.method,
    status: 'pending',
    transactionId: null,
    approvalUrl: input.approvalUrl ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export function markPaymentSucceeded(payment: Payment, transactionId: string): Payment {
  if (payment.status === 'succeeded') return payment;
  return { ...payment, status: 'succeeded', transactionId, updatedAt: new Date() };
}

export function markPaymentFailed(payment: Payment): Payment {
  if (payment.status === 'succeeded') return payment;
  return { ...payment, status: 'failed', updatedAt: new Date() };
}

/** Attaches a redirect approval URL (PayPal) to the payment. */
export function attachApprovalUrl(payment: Payment, url: string): Payment {
  return { ...payment, approvalUrl: url, updatedAt: new Date() };
}
