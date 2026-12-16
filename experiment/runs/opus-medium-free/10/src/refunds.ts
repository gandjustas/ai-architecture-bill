import { PoolClient } from 'pg';
import { Currency, minorToDecimalString } from './currency';
import { paymentGateway } from './paymentGateway';
import { PayPalApiError, paypalClient } from './paypalGateway';

/**
 * Возвраты денег по платежам заказа. Используется отменой заказа (вернуть всё) и возвратом
 * позиций (вернуть часть). Все функции вызываются под блокировкой строки заказа.
 *
 * Распределение: сумма возврата раскладывается по успешным платежам заказа, начиная с последнего
 * (LIFO); с каждого платежа возвращается не больше, чем по нему ещё не возвращено. Каждая часть
 * идёт через провайдера своего платежа, в валюте заказа. Если провайдер отказал по одному платежу,
 * недостающая сумма пробуется со следующего; что не удалось вернуть — outstanding.
 */

export interface RefundablePayment {
  id: number;
  method: 'card' | 'paypal';
  amountKopecks: number;
  refundedKopecks: number;
  failedAttempts: number;
  currency: Currency;
  transactionId: string | null;
}

export interface RefundPortion {
  paymentId: number;
  method: 'card' | 'paypal';
  amountKopecks: number;
  currency: Currency;
  refundId: string;
}

export interface RefundFailure {
  paymentId: number;
  method: 'card' | 'paypal';
  amountKopecks: number;
  reason: string;
}

export interface RefundDistribution {
  refunded: RefundPortion[];
  failures: RefundFailure[];
  refundedKopecks: number;
  outstandingKopecks: number;
}

type ProviderOutcome = { status: 'succeeded'; refundId: string } | { status: 'failed'; reason: string };

/** Успешные платежи заказа с уже возвращённой по ним суммой. */
export async function loadRefundablePayments(client: PoolClient, orderId: number): Promise<RefundablePayment[]> {
  const result = await client.query<RefundablePayment>(
    `SELECT p.id, p.method, p.amount_kopecks AS "amountKopecks", p.currency,
            p.gateway_transaction_id AS "transactionId",
            COALESCE(SUM(r.amount_kopecks) FILTER (WHERE r.status = 'succeeded'), 0)::bigint AS "refundedKopecks",
            COUNT(r.id) FILTER (WHERE r.status = 'failed')::int AS "failedAttempts"
     FROM payments p
     LEFT JOIN refunds r ON r.payment_id = p.id
     WHERE p.order_id = $1 AND p.status = 'succeeded'
     GROUP BY p.id
     ORDER BY p.id DESC`,
    [orderId],
  );
  return result.rows;
}

export function refundableKopecks(payments: RefundablePayment[]): number {
  return payments.reduce((sum, p) => sum + (p.amountKopecks - p.refundedKopecks), 0);
}

/** Возврат части или всего платежа через провайдера, которым он был сделан. */
async function refundThroughProvider(
  payment: RefundablePayment,
  amountKopecks: number,
  reason: string,
  idempotencyKey: string,
): Promise<ProviderOutcome> {
  if (!payment.transactionId) return { status: 'failed', reason: 'missing_transaction_id' };
  if (payment.method === 'card') {
    const result = await paymentGateway.refund({
      transactionId: payment.transactionId,
      amountKopecks,
      currency: payment.currency,
      reason,
      idempotencyKey,
    });
    return result.status === 'succeeded' ? result : { status: 'failed', reason: result.reason };
  }
  try {
    const result = await paypalClient.refundCapture(
      payment.transactionId,
      {
        amount: { currency_code: payment.currency, value: minorToDecimalString(amountKopecks, payment.currency) },
        note_to_payer: reason.slice(0, 255),
      },
      idempotencyKey,
    );
    // PENDING в реальном PayPal означает, что возврат будет завершён позже; заглушка
    // всегда отвечает COMPLETED, поэтому здесь PENDING считаем неуспехом.
    return result.status === 'COMPLETED'
      ? { status: 'succeeded', refundId: result.id }
      : { status: 'failed', reason: `paypal_refund_${result.status.toLowerCase()}` };
  } catch (err) {
    if (err instanceof PayPalApiError) return { status: 'failed', reason: err.code.toLowerCase() };
    throw err;
  }
}

/**
 * Возвращает amount (или 'all' — всё невозвращённое) по платежам заказа и записывает
 * результаты в refunds. Ключ идемпотентности включает keyPrefix, платёж и номер попытки,
 * поэтому повтор после отказа провайдера — новый запрос, а повтор того же запроса — нет.
 */
export async function distributeRefund(
  client: PoolClient,
  opts: {
    orderId: number;
    currency: Currency;
    amount: number | 'all';
    reason: string;
    keyPrefix: string;
    returnId: number | null;
  },
): Promise<RefundDistribution> {
  const payments = await loadRefundablePayments(client, opts.orderId);
  for (const p of payments) {
    if (p.currency !== opts.currency) {
      throw new Error(`Payment ${p.id} currency ${p.currency} differs from order currency ${opts.currency}`);
    }
  }
  const available = refundableKopecks(payments);
  let need = opts.amount === 'all' ? available : opts.amount;
  if (need > available) {
    throw new Error(`Refund ${need} exceeds refundable amount ${available} for order ${opts.orderId}`);
  }

  const refunded: RefundPortion[] = [];
  const failures: RefundFailure[] = [];
  for (const payment of payments) {
    if (need <= 0) break;
    const portion = Math.min(need, payment.amountKopecks - payment.refundedKopecks);
    if (portion <= 0) continue;
    const key = `${opts.keyPrefix}-p${payment.id}-a${payment.failedAttempts + 1}`;
    const result = await refundThroughProvider(payment, portion, opts.reason, key);
    if (result.status === 'failed') {
      await client.query(
        `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, failure_reason, reason, return_id)
         VALUES ($1, $2, $3, $4, $5, 'failed', $6, $7, $8)`,
        [opts.orderId, payment.id, payment.method, portion, payment.currency, result.reason, opts.reason, opts.returnId],
      );
      failures.push({ paymentId: payment.id, method: payment.method, amountKopecks: portion, reason: result.reason });
      continue; // недостающую сумму пробуем вернуть со следующего платежа
    }
    await client.query(
      `INSERT INTO refunds (order_id, payment_id, method, amount_kopecks, currency, status, provider_refund_id, reason, return_id)
       VALUES ($1, $2, $3, $4, $5, 'succeeded', $6, $7, $8)`,
      [opts.orderId, payment.id, payment.method, portion, payment.currency, result.refundId, opts.reason, opts.returnId],
    );
    refunded.push({
      paymentId: payment.id,
      method: payment.method,
      amountKopecks: portion,
      currency: payment.currency,
      refundId: result.refundId,
    });
    need -= portion;
  }
  const refundedKopecks = refunded.reduce((sum, r) => sum + r.amountKopecks, 0);
  return { refunded, failures, refundedKopecks, outstandingKopecks: need };
}

/**
 * Сумма к возврату за позиции с учётом скидки заказа. Скидка распределяется пропорционально:
 * «чистая» стоимость первых x копеек суммы позиций = floor(x × total / subtotal). Возврат
 * = net(возвращено после) − net(возвращено до). Так сумма всех возвратов телескопически
 * не превышает total, а при возврате всех позиций равна total ровно.
 */
export function netReturnAmount(
  subtotalKopecks: number,
  totalKopecks: number,
  returnedGrossBefore: number,
  returnedGrossThis: number,
): number {
  if (subtotalKopecks <= 0) return 0;
  const net = (gross: number) =>
    Number((BigInt(gross) * BigInt(totalKopecks)) / BigInt(subtotalKopecks)); // BigInt-деление = floor
  return net(returnedGrossBefore + returnedGrossThis) - net(returnedGrossBefore);
}

export function methodName(method: string): string {
  return method === 'card' ? 'банковская карта' : 'PayPal';
}
