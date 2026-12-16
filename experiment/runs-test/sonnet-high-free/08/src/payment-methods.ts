import type { Currency } from './currency.js';
import { badRequest } from './errors.js';
import { kopecksToDecimal, luhnValid } from './gateway.js';
import type {
  CardDetails,
  ChargeResult,
  PayPalClient,
  PaymentGateway,
  RefundResult,
} from './gateway.js';
import { asObject, requireInt, requireString } from './validation.js';

export type PaymentMethod = 'card' | 'paypal';

export interface PaymentProviders {
  card: PaymentGateway;
  paypal: PayPalClient;
}

/** A parsed, validated payment request, independent of the provider behind it. */
export interface PaymentAttempt {
  method: PaymentMethod;
  cardLast4: string | null;
  payerEmail: string | null;
  charge(order: { id: number; amountKopecks: number; currency: Currency }): Promise<ChargeResult>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseCard(raw: unknown): CardDetails {
  const body = asObject(raw);
  const number = requireString(body, 'number', { max: 32 }).replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(number) || !luhnValid(number)) throw badRequest('Invalid card number');
  const expMonth = requireInt(body, 'expMonth', 1, 12);
  const expYear = requireInt(body, 'expYear', 2000, 2200);
  const now = new Date();
  if (
    expYear < now.getUTCFullYear() ||
    (expYear === now.getUTCFullYear() && expMonth < now.getUTCMonth() + 1)
  ) {
    throw badRequest('Card has expired');
  }
  const cvc = requireString(body, 'cvc', { max: 4 });
  if (!/^\d{3,4}$/.test(cvc)) throw badRequest('Invalid cvc');
  return { number, expMonth, expYear, cvc };
}

/**
 * Request body: { method: "card", card: {...} } or { method: "paypal", paypal: { email } }.
 * A missing method means "card" (the original request shape).
 */
export function parsePaymentRequest(raw: unknown, providers: PaymentProviders): PaymentAttempt {
  const body = asObject(raw);
  const method = body.method === undefined ? 'card' : body.method;

  if (method === 'card') {
    const card = parseCard(body.card);
    return {
      method: 'card',
      cardLast4: card.number.slice(-4),
      payerEmail: null,
      charge: (order) => providers.card.charge(card, order.amountKopecks, order.id, order.currency),
    };
  }

  if (method === 'paypal') {
    const pp = asObject(body.paypal);
    const email = requireString(pp, 'email', { max: 254 }).toLowerCase();
    if (!EMAIL_RE.test(email)) throw badRequest('Invalid PayPal account email');
    return {
      method: 'paypal',
      cardLast4: null,
      payerEmail: email,
      async charge(order): Promise<ChargeResult> {
        const created = await providers.paypal.createOrder({
          referenceId: `order-${order.id}`,
          amount: { currencyCode: order.currency, value: kopecksToDecimal(order.amountKopecks) },
        });
        const capture = await providers.paypal.captureOrder(created.id, { email });
        return capture.status === 'COMPLETED'
          ? { approved: true, reference: `${created.id}/${capture.id}` }
          : { approved: false, reason: (capture.statusDetails ?? 'declined').toLowerCase() };
      },
    };
  }

  throw badRequest('Unsupported payment method (use "card" or "paypal")');
}

/**
 * Refunds a succeeded payment through the provider that took the money.
 * `gatewayRef` is the reference stored when the payment was charged.
 */
export async function refundPayment(
  providers: PaymentProviders,
  payment: { method: PaymentMethod; gatewayRef: string; amountKopecks: number; currency: Currency },
  orderId: number,
  reason: string,
): Promise<RefundResult> {
  if (payment.method === 'card') {
    return providers.card.refund(payment.gatewayRef, payment.amountKopecks, orderId, payment.currency, reason);
  }
  // PayPal references are stored as "<paypal order id>/<capture id>"; refunds use the capture id.
  const captureId = payment.gatewayRef.split('/').pop()!;
  const refund = await providers.paypal.refundCapture(captureId, {
    amount: { currencyCode: payment.currency, value: kopecksToDecimal(payment.amountKopecks) },
    invoiceId: `order-${orderId}`,
    noteToPayer: reason.slice(0, 255),
  });
  return refund.status === 'COMPLETED'
    ? { approved: true, reference: refund.id }
    : { approved: false, reason: (refund.statusDetails ?? 'failed').toLowerCase() };
}
