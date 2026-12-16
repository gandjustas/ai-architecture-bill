import { randomUUID } from 'node:crypto';
import { HttpError } from './errors';

export type Currency = 'RUB' | 'USD' | 'EUR';
type Money = { minorUnits: string; currency: Currency };

const minimumPaymentMinorUnits: Record<Currency, bigint> = {
  RUB: 10_000n,
  USD: 200n,
  EUR: 200n
};

export function decimalAmount(minorUnits: string) {
  const digits = minorUnits.padStart(3, '0');
  return digits.slice(0, -2) + '.' + digits.slice(-2);
}

function payPalAmount(money: Money) {
  return { currency_code: money.currency, value: decimalAmount(money.minorUnits) };
}

function chargeTestCard(token: unknown, amount: Money) {
  if (token === 'card_declined') throw new HttpError(402, 'Банк отклонил платёж');
  if (token !== 'card_ok') throw new HttpError(400, 'Неизвестный тестовый токен карты');
  return { payment_ref: randomUUID(), currency: amount.currency };
}

// Заглушка PayPal списывает средства по подтверждённому заказу кошелька.
function capturePayPalOrder(request: { order_id: string; amount: ReturnType<typeof payPalAmount> }) {
  switch (request.order_id) {
    case 'paypal_approved':
      return { status: 'COMPLETED', capture_id: randomUUID(), amount: request.amount } as const;
    case 'paypal_declined':
      return { status: 'DENIED' } as const;
    default:
      return { status: 'ORDER_NOT_FOUND' } as const;
  }
}

export function checkOrderMinimum(amount: Money) {
  const minimum = minimumPaymentMinorUnits[amount.currency];
  if (BigInt(amount.minorUnits) < minimum) {
    throw new HttpError(422, `Минимальная сумма оплаты — ${decimalAmount(minimum.toString())} ${amount.currency}`);
  }
}

export function collectPayment(body: Record<string, unknown> | undefined, amount: Money) {
  const method = body?.payment_method === undefined ? 'card' : body.payment_method;
  switch (method) {
    case 'card':
      return { payment_method: method, ...chargeTestCard(body?.card_token, amount) };
    case 'paypal': {
      if (typeof body?.paypal_order_id !== 'string') {
        throw new HttpError(400, 'Укажите paypal_order_id');
      }
      const capture = capturePayPalOrder({ order_id: body.paypal_order_id, amount: payPalAmount(amount) });
      if (capture.status === 'ORDER_NOT_FOUND') throw new HttpError(400, 'Неизвестный тестовый заказ PayPal');
      if (capture.status === 'DENIED') throw new HttpError(402, 'PayPal отклонил платёж');
      return { payment_method: method, payment_ref: capture.capture_id, currency: capture.amount.currency_code };
    }
    default:
      throw new HttpError(400, 'Выберите способ оплаты card или paypal');
  }
}

// Каждый возврат части исходного платежа получает отдельный идентификатор.
function refundCard(chargeId: string, amount: Money, reason: string) {
  return { refund_ref: 'card-refund-' + randomUUID(), chargeId, refund_amount_kopecks: amount.minorUnits, currency: amount.currency, reason };
}

function refundPayPalCapture(request: { capture_id: string; amount: ReturnType<typeof payPalAmount>; note_to_payer: string }) {
  return { id: 'paypal-refund-' + randomUUID(), capture_id: request.capture_id, amount: request.amount, note_to_payer: request.note_to_payer };
}

export function refundPayment(method: string, paymentRef: string, amount: Money, reason: string) {
  switch (method) {
    case 'card':
      return refundCard(paymentRef, amount, reason);
    case 'paypal': {
      const refund = refundPayPalCapture({ capture_id: paymentRef, amount: payPalAmount(amount), note_to_payer: reason });
      return { refund_ref: refund.id, refund_amount_kopecks: amount.minorUnits, currency: refund.amount.currency_code, reason: refund.note_to_payer };
    }
    default:
      throw new Error('Неизвестный провайдер исходного платежа');
  }
}
