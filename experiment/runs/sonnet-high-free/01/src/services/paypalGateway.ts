import { randomUUID } from 'node:crypto';
import { config } from '../config';

/**
 * ЗАГЛУШКА PayPal (по мотивам Orders v2 API). Реальных запросов и списаний нет.
 *
 * В отличие от карточного шлюза, оплата двухшаговая и с участием покупателя:
 *   1. createOrder  -> PayPal-заказ в статусе CREATED и ссылка `approve`;
 *   2. покупатель открывает ссылку и подтверждает платёж на стороне PayPal;
 *   3. captureOrder -> списание (COMPLETED) либо ошибка.
 *
 * Суммы в PayPal — строки с десятичной точкой («12.34») и код валюты, а не копейки.
 *
 * Подтверждение покупателя имитирует эндпоинт `GET /api/stub/paypal/approve/:id`
 * (доступен только вне production): `?outcome=approve` (по умолчанию) — покупатель подтвердил платёж,
 * `?outcome=decline` — подтвердил, но PayPal отклонит списание (INSTRUMENT_DECLINED).
 * Состояние хранится в памяти процесса — после перезапуска незавершённые PayPal-заказы теряются.
 */

export const PAYPAL_CURRENCY = 'RUB';

export type PayPalIssue = 'ORDER_NOT_FOUND' | 'ORDER_NOT_APPROVED' | 'INSTRUMENT_DECLINED' | 'ORDER_ALREADY_CAPTURED';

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
  value: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  declineOnCapture: boolean;
  captureId?: string;
}

const store = new Map<string, StubOrder>();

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

export async function createOrder(req: { amountKopecks: number; referenceId: string }): Promise<PayPalOrder> {
  const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
  store.set(id, {
    referenceId: req.referenceId,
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
              amount: { currency_code: PAYPAL_CURRENCY, value: order.value },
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

export function stubGetOrder(paypalOrderId: string): { id: string; status: string; amount: string } | null {
  const order = store.get(paypalOrderId);
  return order ? { id: paypalOrderId, status: order.status, amount: order.value } : null;
}
