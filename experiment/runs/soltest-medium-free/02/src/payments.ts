import { randomUUID } from 'node:crypto';
import { HttpError } from './http';

export type PaymentMethod = 'card' | 'paypal';

export type PaymentRequest =
  | { method: 'card'; cardToken: string }
  | { method: 'paypal'; checkoutId: string };

export function chargeCard(cardToken: string): string {
  if (cardToken !== 'tok_visa') throw new HttpError(402, 'Card payment declined');
  return randomUUID();
}

export function refundCard(chargeId: string, amountCents: number) {
  return { chargeId, amountCents, refundId: randomUUID() };
}

export function paypalAmount(totalCents: string): { currencyCode: 'RUB'; value: string } {
  const cents = totalCents.padStart(3, '0');
  return { currencyCode: 'RUB', value: `${cents.slice(0, -2)}.${cents.slice(-2)}` };
}

export const paypal = {
  createOrder(purchaseUnit: { referenceId: string; amount: { currencyCode: 'RUB'; value: string } }) {
    return { id: randomUUID(), status: 'CREATED' as const, purchaseUnits: [purchaseUnit] };
  },

  captureOrder(checkoutId: string) {
    return {
      id: checkoutId,
      status: 'COMPLETED' as const,
      capture: { id: randomUUID() },
    };
  },

  refundCapture(captureId: string, request: { amount: { currencyCode: 'RUB'; value: string } }) {
    return { id: randomUUID(), captureId, status: 'COMPLETED' as const, amount: request.amount };
  },
};
