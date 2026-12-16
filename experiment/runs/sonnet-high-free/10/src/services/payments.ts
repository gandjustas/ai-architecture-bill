import type { AuthUser } from '../auth';
import type { Currency } from '../currency';
import { pool } from '../db';
import { HttpError } from '../errors';
import { can } from '../permissions';
import { inUserRegion } from '../regions';
import type { PaymentMethod } from './orders';

export interface PaymentView {
  id: number;
  orderId: number;
  userId: number; // владелец заказа
  /** Регион доставки заказа (по нему сотрудники получают доступ к платежу). */
  deliveryRegion: string | null;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  cardLast4: string | null;
  gatewayReference: string | null;
  failureReason: string | null;
  createdAt: string;
  /**
   * Сводный статус возвратов по этому платежу (только чтение): `pending`, если есть незавершённый;
   * иначе `succeeded`, если есть выполненный; иначе `failed`, если все отклонены; null — возвратов не было.
   * По одному платежу может быть несколько возвратов (частичные возвраты, возврат при отмене).
   */
  refundStatus: 'pending' | 'succeeded' | 'failed' | null;
  /** Сколько по платежу уже возвращено (сумма выполненных возвратов). */
  refundedKopecks: number;
}

const PAYMENT_SELECT = `
  SELECT p.id, p.order_id, o.user_id, o.delivery_region, p.method, p.amount_kopecks, p.currency, p.status, p.card_last4,
         p.gateway_reference, p.failure_reason, p.created_at,
         (SELECT CASE WHEN bool_or(r.status = 'pending') THEN 'pending'
                      WHEN bool_or(r.status = 'succeeded') THEN 'succeeded'
                      WHEN count(*) > 0 THEN 'failed' END
          FROM refunds r WHERE r.payment_id = p.id) AS refund_status,
         (SELECT COALESCE(SUM(r.amount_kopecks), 0)::bigint
          FROM refunds r WHERE r.payment_id = p.id AND r.status = 'succeeded') AS refunded_kopecks
  FROM payments p
  JOIN orders o ON o.id = p.order_id`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toView(row: any): PaymentView {
  return {
    id: row.id,
    orderId: row.order_id,
    userId: row.user_id,
    deliveryRegion: row.delivery_region,
    method: row.method,
    amountKopecks: row.amount_kopecks,
    currency: row.currency,
    status: row.status,
    cardLast4: row.card_last4,
    gatewayReference: row.gateway_reference,
    failureReason: row.failure_reason,
    createdAt: row.created_at.toISOString(),
    refundStatus: row.refund_status,
    refundedKopecks: row.refunded_kopecks,
  };
}

export interface ListPaymentsFilter {
  orderId?: number;
  userId?: number;
  status?: 'succeeded' | 'failed';
  method?: PaymentMethod;
  limit: number;
  offset: number;
}

/**
 * Платежи по заказам СВОЕГО региона доставки видят роли с правом payments:read_all (поддержка,
 * администратор); у сотрудника без региона платежей нет. Покупатель — только по своим заказам.
 */
export async function listPayments(user: AuthUser, f: ListPaymentsFilter) {
  const all = can(user.role, 'payments:read_all');
  if (all && user.region === null) {
    return { items: [], total: 0, limit: f.limit, offset: f.offset };
  }
  const conditions: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    conditions.push(sql.replace('?', `$${params.length}`));
  };

  if (all) {
    add('o.delivery_region = ?', user.region);
    if (f.userId !== undefined) add('o.user_id = ?', f.userId);
  } else {
    add('o.user_id = ?', user.id);
  }
  if (f.orderId !== undefined) add('p.order_id = ?', f.orderId);
  if (f.status) add('p.status = ?', f.status);
  if (f.method) add('p.method = ?', f.method);
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  const count = await pool.query(
    `SELECT count(*) AS total FROM payments p JOIN orders o ON o.id = p.order_id ${where}`,
    params,
  );
  const { rows } = await pool.query(
    `${PAYMENT_SELECT} ${where} ORDER BY p.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, f.limit, f.offset],
  );
  return { items: rows.map(toView), total: count.rows[0].total, limit: f.limit, offset: f.offset };
}

export async function getPayment(user: AuthUser, paymentId: number): Promise<PaymentView> {
  const { rows } = await pool.query(`${PAYMENT_SELECT} WHERE p.id = $1`, [paymentId]);
  const row = rows[0];
  // Платёж по заказу чужого региона для сотрудника выглядит как несуществующий (404).
  const allowed =
    row &&
    (row.user_id === user.id ||
      (can(user.role, 'payments:read_all') && inUserRegion(user, row.delivery_region)));
  if (!allowed) {
    throw new HttpError(404, 'payment_not_found', 'Платёж не найден');
  }
  return toView(row);
}
