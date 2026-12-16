import { randomUUID } from 'node:crypto';
import { HttpError } from './http';
import { Currency, formatAmount } from './money';

export type PaymentMethod = 'card' | 'paypal';

export type PaymentRequest =
  | { method: 'card'; cardToken: string; amountCents?: number; idempotencyKey?: string }
  | { method: 'paypal'; checkoutId: string; amountCents?: number };

export function chargeCard(cardToken: string, amountCents: number, currency: Currency) {
  if (cardToken !== 'tok_visa') throw new HttpError(402, 'Card payment declined');
  return { chargeId: randomUUID(), amountCents, currency };
}

export function refundCard(chargeId: string, amountCents: number, currency: Currency, reason: string) {
  return { chargeId, amountCents, currency, reason, refundId: randomUUID() };
}

type PayPalAmount = { currencyCode: Currency; value: string };

export function paypalAmount(totalCents: string, currency: Currency): PayPalAmount {
  return { currencyCode: currency, value: formatAmount(totalCents) };
}

export const paypal = {
  createOrder(purchaseUnit: { referenceId: string; amount: PayPalAmount }) {
    return { id: randomUUID(), status: 'CREATED' as const, purchaseUnits: [purchaseUnit] };
  },

  captureOrder(checkoutId: string) {
    return {
      id: checkoutId,
      status: 'COMPLETED' as const,
      capture: { id: randomUUID() },
    };
  },

  refundCapture(captureId: string, request: { amount: PayPalAmount; noteToPayer: string }) {
    return { id: randomUUID(), captureId, status: 'COMPLETED' as const, ...request };
  },
};
