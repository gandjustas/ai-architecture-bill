// PayPal stub gateway. Different shape from the card gateway: two-step flow
// like the real PayPal v2 API (create order -> capture), not a one-shot charge.

export interface PaypalOrder {
  id: string;
  intent: 'CAPTURE';
  status: 'CREATED' | 'COMPLETED';
  payer: { email_address: string };
  purchase_units: [{ amount: { currency_code: string; value: string } }];
}

// like POST /v2/checkout/orders
export function paypalCreateOrder(paypalEmail: string, amountKopecks: number, currency: string = 'RUB'): PaypalOrder {
  return {
    id: `PAYPAL-${Date.now()}`,
    intent: 'CAPTURE',
    status: 'CREATED',
    payer: { email_address: paypalEmail },
    purchase_units: [
      { amount: { currency_code: currency, value: (amountKopecks / 100).toFixed(2) } },
    ],
  };
}

// like POST /v2/checkout/orders/{id}/capture
export function paypalCaptureOrder(created: PaypalOrder): PaypalOrder {
  return { ...created, status: 'COMPLETED' };
}

// like POST /v2/payments/captures/{capture_id}/refund
export function paypalRefund(captureId: string, amountKopecks: number, currency: string = 'RUB', reason: string = '') {
  return {
    id: `REFUND-${Date.now()}`,
    status: 'COMPLETED',
    capture_id: captureId,
    note_to_payer: reason,
    amount: { currency_code: currency, value: (amountKopecks / 100).toFixed(2) },
  };
}
