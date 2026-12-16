import { randomUUID } from 'node:crypto';
import { HttpError } from './errors';

function chargeTestCard(token: unknown) {
  if (token === 'card_declined') throw new HttpError(402, 'Банк отклонил платёж');
  if (token !== 'card_ok') throw new HttpError(400, 'Неизвестный тестовый токен карты');
  return randomUUID();
}

// Заглушка PayPal списывает средства по подтверждённому заказу кошелька.
function capturePayPalOrder(request: { order_id: string }) {
  switch (request.order_id) {
    case 'paypal_approved':
      return { status: 'COMPLETED', capture_id: randomUUID() } as const;
    case 'paypal_declined':
      return { status: 'DENIED' } as const;
    default:
      return { status: 'ORDER_NOT_FOUND' } as const;
  }
}

export function collectPayment(body: Record<string, unknown> | undefined) {
  const method = body?.payment_method === undefined ? 'card' : body.payment_method;
  switch (method) {
    case 'card':
      return { payment_method: method, payment_ref: chargeTestCard(body?.card_token) };
    case 'paypal': {
      if (typeof body?.paypal_order_id !== 'string') {
        throw new HttpError(400, 'Укажите paypal_order_id');
      }
      const capture = capturePayPalOrder({ order_id: body.paypal_order_id });
      if (capture.status === 'ORDER_NOT_FOUND') throw new HttpError(400, 'Неизвестный тестовый заказ PayPal');
      if (capture.status === 'DENIED') throw new HttpError(402, 'PayPal отклонил платёж');
      return { payment_method: method, payment_ref: capture.capture_id };
    }
    default:
      throw new HttpError(400, 'Выберите способ оплаты card или paypal');
  }
}

// Обе заглушки моделируют полный возврат по исходному платежу.
function refundCard(chargeId: string, amountKopecks: string) {
  return { refund_ref: 'card-refund-' + chargeId, refund_amount_kopecks: amountKopecks };
}

function refundPayPalCapture(request: { capture_id: string; amount_kopecks: string }) {
  return { id: 'paypal-refund-' + request.capture_id, refunded_kopecks: request.amount_kopecks };
}

export function refundPayment(method: string, paymentRef: string, amountKopecks: string) {
  switch (method) {
    case 'card':
      return refundCard(paymentRef, amountKopecks);
    case 'paypal': {
      const refund = refundPayPalCapture({ capture_id: paymentRef, amount_kopecks: amountKopecks });
      return { refund_ref: refund.id, refund_amount_kopecks: refund.refunded_kopecks };
    }
    default:
      throw new Error('Неизвестный провайдер исходного платежа');
  }
}
