import { z } from 'zod';
import { charge } from './gateway.js';
import { captureCheckout, createCheckout } from './paypal.js';

const card = z.object({
  method: z.literal('card').default('card'),
  card_token: z.enum(['card_success', 'card_declined'])
}).strict();

const paypal = z.object({
  method: z.literal('paypal'),
  approval_token: z.enum(['paypal_success', 'paypal_declined'])
}).strict();

export const paymentRequest = z.union([card, paypal]);

export function processPayment(
  orderId: string,
  amountKopecks: number,
  payment: z.infer<typeof paymentRequest>
): string | null {
  if (payment.method === 'card') {
    return charge(orderId, amountKopecks, payment.card_token)?.paymentId ?? null;
  }

  // PayPal принимает десятичную строку в рублях. Формируем её без округления.
  const digits = String(amountKopecks).padStart(3, '0');
  const value = digits.slice(0, -2) + '.' + digits.slice(-2);
  const checkout = createCheckout({
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: orderId, amount: { currency_code: 'RUB', value } }]
  });
  const result = captureCheckout(checkout, payment.approval_token);
  return result.status === 'COMPLETED' ? result.capture.id : null;
}
