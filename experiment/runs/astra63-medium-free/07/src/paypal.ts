import { randomUUID } from 'node:crypto';
import type { Currency } from './money.js';

type PayPalAmount = { currency_code: Currency; value: string };

// Локальная модель PayPal. Создание заказа и подтверждение платежа разделены.
type CheckoutRequest = {
  intent: 'CAPTURE';
  purchase_units: [{
    reference_id: string;
    amount: PayPalAmount;
  }];
};

export function createCheckout(request: CheckoutRequest) {
  return { id: 'PP-' + randomUUID(), status: 'CREATED' as const, ...request };
}

export function refundCapture(captureId: string, request: {
  amount: PayPalAmount;
  note_to_payer: string;
}) {
  return {
    id: 'REF-' + randomUUID(),
    status: 'COMPLETED' as const,
    capture_id: captureId,
    amount: request.amount,
    note_to_payer: request.note_to_payer
  };
}

export function captureCheckout(
  checkout: ReturnType<typeof createCheckout>,
  approvalToken: 'paypal_success' | 'paypal_declined'
) {
  if (approvalToken === 'paypal_declined') {
    return { status: 'DECLINED' as const, id: checkout.id };
  }
  const [unit] = checkout.purchase_units;
  return {
    status: 'COMPLETED' as const,
    id: checkout.id,
    capture: { id: 'CAP-' + randomUUID(), amount: unit.amount, reference_id: unit.reference_id }
  };
}
