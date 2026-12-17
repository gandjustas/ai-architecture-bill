import { randomUUID } from 'crypto';
import { PaymentMethod } from './payment';

/** Refund of a paid order, created when the order is cancelled. */

export interface Refund {
  id: string;
  paymentId: string;
  orderId: string;
  amountCents: number;
  /** Provider that performed the refund (same as the payment method). */
  method: PaymentMethod;
  createdAt: Date;
}

export interface CreateRefundInput {
  paymentId: string;
  orderId: string;
  amountCents: number;
  method: PaymentMethod;
}

export function createRefund(input: CreateRefundInput, id: string = randomUUID()): Refund {
  return {
    id,
    paymentId: input.paymentId,
    orderId: input.orderId,
    amountCents: input.amountCents,
    method: input.method,
    createdAt: new Date(),
  };
}