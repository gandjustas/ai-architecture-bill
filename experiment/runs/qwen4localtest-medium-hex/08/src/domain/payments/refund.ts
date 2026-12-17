import { randomUUID } from 'crypto';
import { Currency } from '../shared/currency';
import { PaymentMethod } from './payment';

/** Refund of a paid order, created when the order is cancelled. */

export interface Refund {
  id: string;
  paymentId: string;
  orderId: string;
  amountCents: number;
  /** Currency of the order; the refund is performed in it. */
  currency: Currency;
  /** Provider that performed the refund (same as the payment method). */
  method: PaymentMethod;
  /** Cancellation reason provided by the person who cancels the order. */
  reason: string;
  createdAt: Date;
}

export interface CreateRefundInput {
  paymentId: string;
  orderId: string;
  amountCents: number;
  currency: Currency;
  method: PaymentMethod;
  reason: string;
}

export function createRefund(input: CreateRefundInput, id: string = randomUUID()): Refund {
  return {
    id,
    paymentId: input.paymentId,
    orderId: input.orderId,
    amountCents: input.amountCents,
    currency: input.currency,
    method: input.method,
    reason: input.reason,
    createdAt: new Date(),
  };
}