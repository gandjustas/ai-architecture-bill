import crypto from 'crypto';

// PayPal — заглушка API.
// Не похож на карточный шлюз: сначала создаётся заказ с ссылкой на одобрение
// (createPayPalOrder), затем он захватывается (capturePayPalOrder),
// возврат — через refundPayPalOrder.

const CURRENCIES = ['RUB', 'USD', 'EUR'];

function checkCurrency(currency: string): boolean {
  return typeof currency === 'string' && CURRENCIES.includes(currency);
}

interface StubOrder {
  id: string;
  shopOrderId: number;
  amountCents: number;
  currency: string;
  status: 'created' | 'captured' | 'refunded';
  refundedCents: number;
}

const orders = new Map<string, StubOrder>();

export function getPayPalOrder(paypalOrderId: string): { id: string; shopOrderId: number; amountCents: number; currency: string; status: string } | null {
  const order = orders.get(paypalOrderId);
  if (!order) return null;
  return { id: order.id, shopOrderId: order.shopOrderId, amountCents: order.amountCents, currency: order.currency, status: order.status };
}

export function createPayPalOrder(
  shopOrderId: number,
  amountCents: number,
  currency = 'RUB'
): { id: string; approval_url: string; currency: string } {
  if (!checkCurrency(currency)) throw new Error('invalid currency');
  const id = 'PAYPAL-' + crypto.randomBytes(8).toString('hex').toUpperCase();
  orders.set(id, { id, shopOrderId, amountCents, currency, status: 'created', refundedCents: 0 });
  return { id, approval_url: `https://www.paypal.example/checkoutnow?token=${id}`, currency };
}

export function capturePayPalOrder(
  paypalOrderId: string,
  shopOrderId: number,
  currency = 'RUB'
): { ok: boolean; code: string; currency?: string } {
  const order = orders.get(paypalOrderId);
  if (!order || order.shopOrderId !== shopOrderId) return { ok: false, code: 'invalid_order' };
  if (!checkCurrency(currency) || order.currency !== currency) return { ok: false, code: 'invalid_currency' };
  if (order.status === 'captured') return { ok: false, code: 'already_captured' };
  if (order.status === 'refunded') return { ok: false, code: 'already_refunded' };
  order.status = 'captured';
  return {
    ok: true,
    code: 'PAYPAL-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
    currency: order.currency,
  };
}

export function refundPayPalOrder(
  paypalOrderId: string,
  shopOrderId: number,
  currency = 'RUB',
  amountCents: number,
  reason?: string
): { ok: boolean; code: string; currency?: string; reason?: string } {
  const order = orders.get(paypalOrderId);
  if (!order || order.shopOrderId !== shopOrderId) return { ok: false, code: 'invalid_order' };
  if (!checkCurrency(currency) || order.currency !== currency) return { ok: false, code: 'invalid_currency' };
  if (order.status === 'refunded') return { ok: false, code: 'already_refunded' };
  if (order.status !== 'captured') return { ok: false, code: 'not_captured' };
  if (!Number.isInteger(amountCents) || amountCents <= 0) return { ok: false, code: 'invalid_amount' };
  if (amountCents > order.amountCents - order.refundedCents) return { ok: false, code: 'invalid_amount' };
  order.refundedCents += amountCents;
  if (order.refundedCents >= order.amountCents) order.status = 'refunded';
  return {
    ok: true,
    code: 'PAYPAL-RFND-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
    currency: order.currency,
    reason,
  };
}
