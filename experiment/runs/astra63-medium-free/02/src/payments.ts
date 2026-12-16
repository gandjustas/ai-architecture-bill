import { z } from 'zod';
import { charge, refundCard } from './gateway.js';
import { captureCheckout, createCheckout, refundCapture } from './paypal.js';

const card = z.object({
  method: z.literal('card').default('card'),
  card_token: z.enum(['card_success', 'card_declined'])
}).strict();

const paypal = z.object({
  method: z.literal('paypal'),
  approval_token: z.enum(['paypal_success', 'paypal_declined'])
}).strict();

export const paymentRequest = z.union([card, paypal]);

function paypalAmount(amountKopecks: number) {
  const digits = String(amountKopecks).padStart(3, '0');
  return { currency_code: 'RUB' as const, value: digits.slice(0, -2) + '.' + digits.slice(-2) };
}

export function refundPayment(method: 'card' | 'paypal', paymentId: string, amountKopecks: number) {
  if (method === 'paypal') {
    return refundCapture(paymentId, { amount: paypalAmount(amountKopecks) }).id;
  }
  return refundCard(paymentId, amountKopecks).refundId;
}

export function processPayment(
  orderId: string,
  amountKopecks: number,
  payment: z.infer<typeof paymentRequest>
): string | null {
  if (payment.method === 'card') {
    return charge(orderId, amountKopecks, payment.card_token)?.paymentId ?? null;
  }

  const checkout = createCheckout({
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: orderId, amount: paypalAmount(amountKopecks) }]
  });
  const result = captureCheckout(checkout, payment.approval_token);
  return result.status === 'COMPLETED' ? result.capture.id : null;
}
