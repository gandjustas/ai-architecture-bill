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
export function paypalCreateOrder(paypalEmail: string, amountKopecks: number): PaypalOrder {
  return {
    id: `PAYPAL-${Date.now()}`,
    intent: 'CAPTURE',
    status: 'CREATED',
    payer: { email_address: paypalEmail },
    purchase_units: [
      { amount: { currency_code: 'RUB', value: (amountKopecks / 100).toFixed(2) } },
    ],
  };
}

// like POST /v2/checkout/orders/{id}/capture
export function paypalCaptureOrder(created: PaypalOrder): PaypalOrder {
  return { ...created, status: 'COMPLETED' };
}
