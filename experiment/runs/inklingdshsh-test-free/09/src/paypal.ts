import crypto from 'node:crypto';
import { HttpError } from './errors.js';
import { SUPPORTED_CURRENCIES } from './currencies.js';

/**
 * Заглушка PayPal API v2 (не похожа на карточный шлюз).
 *
 * Имитирует настоящий двухшаговый поток:
 *   1. POST /v2/checkout/orders                  — создание заказа PayPal (Intent=CAPTURE)
 *   2. POST /v2/checkout/orders/{id}/capture      — захват платежа
 *
 * Успешный захват возвращает status COMPLETED, иначе ошибка 402.
 *
 * Тестовый маркер отказа: email плательщика, содержащий «declined», приводит к отказу
 * захвата (например, buyers@declined.example). 0 и отрицательная сумма — ошибка 400.
 */
const PAYPAL_API_BASE = 'https://api-m.paypal.com/v2/checkout/orders';

export interface PaypalInput {
  amount_kopecks: number;
  currency_code?: string;
  payer_email: string;
}

export interface PaypalResult {
  provider_order_id: string;
  status: 'completed';
  currency_code: string;
  amount_kopecks: number;
  payer_email: string;
}

async function createPaypalOrder(input: PaypalInput & { currency_code: string }): Promise<{ id: string }> {
  // Шаг 1: POST /v2/checkout/orders.
  // Тело запроса: { intent: 'CAPTURE', purchase_units: [{ amount: { value, currency_code } }] }.
  if (!Number.isInteger(input.amount_kopecks) || input.amount_kopecks <= 0) {
    throw new HttpError(400, 'Сумма платежа должна быть положительным целым числом');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.payer_email)) {
    throw new HttpError(400, 'Некорректный email плательщика');
  }
  void PAYPAL_API_BASE;
  // В реальном API заголовки Authorization: Bearer <access_token>. Здесь — заглушка.
  return { id: `PAY-${crypto.randomUUID()}` };
}

async function capturePaypalOrder(id: string, input: PaypalInput & { currency_code: string }): Promise<void> {
  // Шаг 2: POST /v2/checkout/orders/{id}/capture
  // В реальном API захват возвращает status COMPLETED, либо ошибка 422.
  void id;
  void PAYPAL_API_BASE;
  if (/declined/i.test(input.payer_email)) {
    throw new HttpError(402, 'Платёж отклонён PayPal');
  }
}

export async function processPaypalPayment(input: PaypalInput): Promise<PaypalResult> {
  const currencyCode = input.currency_code ?? 'RUB';
  if (!SUPPORTED_CURRENCIES.includes(currencyCode as any)) {
    throw new HttpError(400, 'Неподдерживаемая валюта оплаты');
  }
  const created = await createPaypalOrder({ ...input, currency_code: currencyCode });
  await capturePaypalOrder(created.id, { ...input, currency_code: currencyCode });
  return {
    provider_order_id: created.id,
    status: 'completed',
    currency_code: currencyCode,
    amount_kopecks: input.amount_kopecks,
    payer_email: input.payer_email,
  };
}

export interface PaypalRefundInput {
  provider_order_id: string;
  amount_kopecks: number;
  currency_code?: string;
}

export interface PaypalRefundResult {
  status: 'refunded';
  provider_refund_id: string;
}

/**
 * Заглушка возврата через PayPal (тот же API, что и оплата).
 *  Имитирует POST /v2/payments/captures/{capture_id}/refund
 */
export async function processPaypalRefund(input: PaypalRefundInput): Promise<PaypalRefundResult> {
  if (input?.currency_code !== undefined && !SUPPORTED_CURRENCIES.includes(input.currency_code as any)) {
    throw new HttpError(400, 'Неподдерживаемая валюта возврата');
  }
  const amount = Number(input?.amount_kopecks);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new HttpError(400, 'Сумма возврата должна быть положительным целым числом');
  }
  if (!input?.provider_order_id) {
    throw new HttpError(400, 'Отсутствует идентификатор заказа PayPal');
  }
  return { status: 'refunded', provider_refund_id: `REFP-${crypto.randomUUID()}` };
}
