import crypto from 'crypto';

// PayPal — заглушка API.
// Не похож на карточный шлюз: сначала создаётся заказ с ссылкой на одобрение
// (createPayPalOrder), затем он захватывается (capturePayPalOrder).

interface StubOrder {
  id: string;
  shopOrderId: number;
  amountCents: number;
  status: 'created' | 'captured';
}

const orders = new Map<string, StubOrder>();

export function createPayPalOrder(shopOrderId: number, amountCents: number): { id: string; approval_url: string } {
  const id = 'PAYPAL-' + crypto.randomBytes(8).toString('hex').toUpperCase();
  orders.set(id, { id, shopOrderId, amountCents, status: 'created' });
  return { id, approval_url: `https://www.paypal.example/checkoutnow?token=${id}` };
}

export function capturePayPalOrder(
  paypalOrderId: string,
  shopOrderId: number
): { ok: boolean; code: string } {
  const order = orders.get(paypalOrderId);
  if (!order || order.shopOrderId !== shopOrderId) return { ok: false, code: 'invalid_order' };
  if (order.status === 'captured') return { ok: false, code: 'already_captured' };
  order.status = 'captured';
  return { ok: true, code: 'PAYPAL-' + crypto.randomBytes(6).toString('hex').toUpperCase() };
}
