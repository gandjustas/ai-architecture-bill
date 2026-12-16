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
};
