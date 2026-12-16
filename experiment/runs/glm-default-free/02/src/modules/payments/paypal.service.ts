import { randomUUID } from 'crypto';
import { HttpError } from '../../lib/errors';

export interface PaypalIntent {
  /** Идентификатор платежа в стиле реального PayPal API (PAY-...). */
  paymentId: string;
  /** Токен страницы подтверждения («approval link» в терминах PayPal). */
  approvalToken: string;
}

export interface PaypalCaptureResult {
  status: 'succeeded' | 'failed';
  message: string;
}

/** Максимальная сумма тестового PayPal, копейки (500 000 ₽). */
const PAYPAL_LIMIT_KOPECKS = 50_000_000;

/**
 * Заглушка PayPal Orders API: создание платежа (аналог POST /v2/checkout/orders).
 * Возвращает id платежа и токен страницы подтверждения; деньги пока не списаны.
 */
export function createPaymentIntent(amountKopecks: number): PaypalIntent {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    throw new HttpError(400, 'Некорректная сумма платежа');
  }
  return {
    paymentId: `PAY-${randomUUID().toUpperCase()}`,
    approvalToken: randomUUID(),
  };
}

/**
 * Заглушка PayPal capture (аналог POST /v2/checkout/orders/{id}/capture).
 * Вызывается только для подтверждённого покупателем платежа.
 * Правило отказа: суммы больше лимита тестового шлюза отклоняются.
 */
export function capturePayment(amountKopecks: number): PaypalCaptureResult {
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    return { status: 'failed', message: 'Некорректная сумма платежа' };
  }
  if (amountKopecks > PAYPAL_LIMIT_KOPECKS) {
    return { status: 'failed', message: 'Превышен лимит суммы для тестового PayPal' };
  }
  return { status: 'succeeded', message: 'Платёж успешно проведён (тестовый PayPal)' };
}

/**
 * Заглушка PayPal refund (аналог POST /v2/payments/captures/{id}/refund).
 * Возвращает средства по платежу, проведённому этим же провайдером.
 */
export function refundPayment(
  paymentId: string,
  amountKopecks: number,
): { status: 'succeeded' | 'failed'; transactionId: string; message: string } {
  if (!paymentId.startsWith('PAY-')) {
    return {
      status: 'failed',
      transactionId: '',
      message: 'Некорректный идентификатор платежа PayPal',
    };
  }
  if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
    return { status: 'failed', transactionId: paymentId, message: 'Некорректная сумма возврата' };
  }
  return {
    status: 'succeeded',
    transactionId: `RFD-${randomUUID().toUpperCase()}`,
    message: 'Возврат успешно проведён (тестовый PayPal)',
  };
}
