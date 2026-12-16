import { z } from 'zod';
import { decimalAmount, type Currency, type Money } from './money.js';
import { HttpError } from './http.js';
import { charge, refundCard } from './gateway.js';
import { captureCheckout, createCheckout, refundCapture } from './paypal.js';

const paymentAmount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional();

const card = z.object({
  amount_kopecks: paymentAmount,
  method: z.literal('card').default('card'),
  card_token: z.enum(['card_success', 'card_declined'])
}).strict();

const paypal = z.object({
  amount_kopecks: paymentAmount,
  method: z.literal('paypal'),
  approval_token: z.enum(['paypal_success', 'paypal_declined'])
}).strict();

export const paymentRequest = z.union([card, paypal]);

const minimumPaymentMinor: Record<Currency, number> = {
  RUB: 10_000,
  USD: 200,
  EUR: 200
};

function paypalAmount(money: Money) {
  return { currency_code: money.currency, value: decimalAmount(money.amountMinor) };
}

export function refundPayment(method: 'card' | 'paypal', paymentId: string, money: Money, reason: string) {
  if (method === 'paypal') {
    return refundCapture(paymentId, { amount: paypalAmount(money), note_to_payer: reason }).id;
  }
  return refundCard(paymentId, money, reason).refundId;
}

export function installment(total: Money, paid: number, requested?: number): Money {
  const minimum = minimumPaymentMinor[total.currency];
  if (total.amountMinor < minimum) {
    throw new HttpError(409, `Минимальная сумма заказа — ${decimalAmount(minimum)} ${total.currency}`);
  }
  const remaining = total.amountMinor - paid;
  const amountMinor = requested ?? remaining;
  if (amountMinor <= 0 || amountMinor > remaining) {
    throw new HttpError(409, 'Сумма платежа превышает остаток к оплате');
  }
  return { amountMinor, currency: total.currency };
}

export function processPayment(
  orderId: string,
  money: Money,
  payment: z.infer<typeof paymentRequest>
): string | null {
  if (payment.method === 'card') {
    return charge(orderId, money, payment.card_token)?.paymentId ?? null;
  }

  const checkout = createCheckout({
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: orderId, amount: paypalAmount(money) }]
  });
  const result = captureCheckout(checkout, payment.approval_token);
  return result.status === 'COMPLETED' ? result.capture.id : null;
}
