import { randomUUID } from 'node:crypto';
import { config } from '../config';
import type { Currency } from '../currency';

/**
 * ЗАГЛУШКА PayPal (по мотивам Orders v2 API). Реальных запросов и списаний нет.
 *
 * В отличие от карточного шлюза, оплата двухшаговая и с участием покупателя:
 *   1. createOrder  -> PayPal-заказ в статусе CREATED и ссылка `approve`;
 *   2. покупатель открывает ссылку и подтверждает платёж на стороне PayPal;
 *   3. captureOrder -> списание (COMPLETED) либо ошибка.
 *
 * Суммы в PayPal — строки с десятичной точкой («12.34») и код валюты (RUB/USD/EUR — валюта заказа),
 * а не минорные единицы. Capture и refund идут в валюте PayPal-заказа.
 *
 * Подтверждение покупателя имитирует эндпоинт `GET /api/stub/paypal/approve/:id`
 * (доступен только вне production): `?outcome=approve` (по умолчанию) — покупатель подтвердил платёж,
 * `?outcome=decline` — подтвердил, но PayPal отклонит списание (INSTRUMENT_DECLINED).
 * Состояние хранится в памяти процесса — после перезапуска незавершённые PayPal-заказы теряются.
 */

export type PayPalIssue =
  | 'ORDER_NOT_FOUND'
  | 'ORDER_NOT_APPROVED'
  | 'INSTRUMENT_DECLINED'
  | 'ORDER_ALREADY_CAPTURED'
  | 'CAPTURE_NOT_FOUND'
  | 'CAPTURE_FULLY_REFUNDED'
  | 'REFUND_AMOUNT_EXCEEDS_CAPTURE'
  | 'CURRENCY_MISMATCH';

export class PayPalApiError extends Error {
  constructor(
    public readonly issue: PayPalIssue,
    message: string,
  ) {
    super(message);
  }
}

export interface PayPalOrder {
  id: string;
  status: 'CREATED';
  links: { rel: 'approve' | 'self'; href: string; method: 'GET' }[];
}

export interface PayPalCapture {
  id: string;
  status: 'COMPLETED';
  purchase_units: {
    reference_id: string;
    payments: { captures: { id: string; status: 'COMPLETED'; amount: { currency_code: string; value: string } }[] };
  }[];
}

interface StubOrder {
  referenceId: string;
  currency: Currency;
  value: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  declineOnCapture: boolean;
  captureId?: string;
}

const store = new Map<string, StubOrder>();

/** Совершённые списания (captures) — по ним PayPal делает возвраты. */
const captures = new Map<string, { amountKopecks: number; value: string; currency: Currency; refundedKopecks: number }>();
/** Результаты возвратов по PayPal-Request-Id (идемпотентность). */
const refundsByRequestId = new Map<string, PayPalRefund>();

export interface PayPalRefund {
  id: string;
  status: 'COMPLETED';
  /** Причина возврата, видна плательщику (как note_to_payer в PayPal). */
  note_to_payer: string;
  amount: { currency_code: string; value: string };
}

/**
 * Возврат по capture (аналог POST /v2/payments/captures/{id}/refund). Возврат может быть частичным,
 * по одному capture их может быть несколько, пока сумма возвратов не превысит сумму списания
 * (REFUND_AMOUNT_EXCEEDS_CAPTURE); когда списание возвращено целиком — CAPTURE_FULLY_REFUNDED.
 * requestId — как заголовок PayPal-Request-Id: повтор не создаёт второй возврат.
 */
export async function refundCapture(req: {
  requestId: string;
  captureId: string;
  amountKopecks: number;
  currency: Currency;
  reason: string;
}): Promise<PayPalRefund> {
  const known = refundsByRequestId.get(req.requestId);
  if (known) return known;

  const capture = captures.get(req.captureId);
  if (!capture) throw new PayPalApiError('CAPTURE_NOT_FOUND', 'Списание PayPal не найдено');
  if (capture.refundedKopecks >= capture.amountKopecks) {
    throw new PayPalApiError('CAPTURE_FULLY_REFUNDED', 'Списание уже полностью возвращено');
  }
  if (req.currency !== capture.currency) {
    throw new PayPalApiError('CURRENCY_MISMATCH', 'Возврат возможен только в валюте списания');
  }
  if (capture.refundedKopecks + req.amountKopecks > capture.amountKopecks) {
    throw new PayPalApiError('REFUND_AMOUNT_EXCEEDS_CAPTURE', 'Сумма возвратов превышает сумму списания');
  }
  capture.refundedKopecks += req.amountKopecks;
  const refund: PayPalRefund = {
    id: `REF${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`,
    status: 'COMPLETED',
    note_to_payer: req.reason.slice(0, 255), // PayPal ограничивает note_to_payer 255 символами
    amount: { currency_code: capture.currency, value: kopecksToPayPalValue(req.amountKopecks) },
  };
  refundsByRequestId.set(req.requestId, refund);
  return refund;
}

/** 123456 копеек -> "1234.56" (целочисленная арифметика, без float). */
export function kopecksToPayPalValue(kopecks: number): string {
  const rub = Math.floor(kopecks / 100);
  const kop = kopecks % 100;
  return `${rub}.${String(kop).padStart(2, '0')}`;
}

export function payPalValueToKopecks(value: string): number {
  const [rub, kop = '0'] = value.split('.');
  return Number(rub) * 100 + Number(kop.padEnd(2, '0').slice(0, 2));
}

export async function createOrder(req: {
  amountKopecks: number;
  currency: Currency;
  referenceId: string;
}): Promise<PayPalOrder> {
  const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
  store.set(id, {
    referenceId: req.referenceId,
    currency: req.currency,
    value: kopecksToPayPalValue(req.amountKopecks),
    status: 'CREATED',
    declineOnCapture: false,
  });
  const base = `${config.publicBaseUrl}/api/stub/paypal`;
  return {
    id,
    status: 'CREATED',
    links: [
      { rel: 'self', href: `${base}/orders/${id}`, method: 'GET' },
      { rel: 'approve', href: `${base}/approve/${id}`, method: 'GET' },
    ],
  };
}

export async function captureOrder(paypalOrderId: string): Promise<PayPalCapture> {
  const order = store.get(paypalOrderId);
  if (!order) throw new PayPalApiError('ORDER_NOT_FOUND', 'PayPal-заказ не найден');
  if (order.status === 'COMPLETED') {
    throw new PayPalApiError('ORDER_ALREADY_CAPTURED', 'PayPal-заказ уже оплачен');
  }
  if (order.status !== 'APPROVED') {
    throw new PayPalApiError('ORDER_NOT_APPROVED', 'Покупатель ещё не подтвердил платёж в PayPal');
  }
  if (order.declineOnCapture) {
    throw new PayPalApiError('INSTRUMENT_DECLINED', 'PayPal отклонил списание');
  }
  order.status = 'COMPLETED';
  order.captureId = `CAP${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`;
  captures.set(order.captureId, {
    amountKopecks: payPalValueToKopecks(order.value),
    value: order.value,
    currency: order.currency,
    refundedKopecks: 0,
  });
  return {
    id: paypalOrderId,
    status: 'COMPLETED',
    purchase_units: [
      {
        reference_id: order.referenceId,
        payments: {
          captures: [
            {
              id: order.captureId,
              status: 'COMPLETED',
              amount: { currency_code: order.currency, value: order.value },
            },
          ],
        },
      },
    ],
  };
}

/** Только для заглушки: имитация действий покупателя на странице PayPal. */
export function stubBuyerApproves(paypalOrderId: string, outcome: 'approve' | 'decline'): boolean {
  const order = store.get(paypalOrderId);
  if (!order || order.status === 'COMPLETED') return false;
  order.status = 'APPROVED';
  order.declineOnCapture = outcome === 'decline';
  return true;
}

export function stubGetOrder(
  paypalOrderId: string,
): { id: string; status: string; amount: { currency_code: string; value: string } } | null {
  const order = store.get(paypalOrderId);
  return order
    ? { id: paypalOrderId, status: order.status, amount: { currency_code: order.currency, value: order.value } }
    : null;
}
