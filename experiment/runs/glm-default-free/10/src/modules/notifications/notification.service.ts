import { pool } from '../../db/pool';
import { Currency, formatAmount } from '../../lib/currency';
import { PaymentMethod } from '../payments/payment.service';

export type NotificationType = 'order_cancelled' | 'order_refunded';

export interface NotificationRecord {
  id: number;
  user_id: number;
  type: NotificationType;
  message: string;
  created_at: Date;
}

export interface NotificationDto {
  id: number;
  userId: number;
  type: NotificationType;
  message: string;
  createdAt: Date;
}

function toDto(row: NotificationRecord): NotificationDto {
  return {
    id: row.id,
    userId: row.user_id,
    type: row.type,
    message: row.message,
    createdAt: row.created_at,
  };
}

/**
 * Заглушка отправки уведомлений: «отправка» — вывод в консоль, история
 * сохраняется в БД (в реальном сервисе здесь был бы email/push-провайдер).
 */
export async function sendNotification(
  userId: number,
  type: NotificationType,
  message: string,
): Promise<NotificationDto> {
  console.log(`[notification] -> user #${userId} (${type}): ${message}`);
  const { rows } = await pool.query<NotificationRecord>(
    `INSERT INTO notifications (user_id, type, message) VALUES ($1, $2, $3) RETURNING *`,
    [userId, type, message],
  );
  return toDto(rows[0]);
}

/** Уведомление об отмене заказа. Если были успешные платежи (в т.ч. частичные),
 *  в уведомление включается общая сумма возврата и способы, которыми платили. */
export async function notifyOrderCancelled(params: {
  userId: number;
  orderId: number;
  reason: string;
  refund: {
    amountMinor: number;
    currency: Currency;
    methods: PaymentMethod[];
  } | null;
}): Promise<void> {
  const { orderId, reason, refund } = params;
  const message =
    refund === null
      ? `Заказ #${orderId} отменён до оплаты. Причина: ${reason}.`
      : `Заказ #${orderId} отменён. Причина: ${reason}. Возврат ${formatAmount(
          refund.amountMinor,
          refund.currency,
        )} оформлен через "${refund.methods
          .map((method) => (method === 'paypal' ? 'PayPal' : 'банковскую карту'))
          .join(' и ')}".`;
  await sendNotification(params.userId, 'order_cancelled', message);
}

/** Уведомление о частичном возврате позиций заказа (без отмены заказа). */
export async function notifyOrderRefunded(params: {
  userId: number;
  orderId: number;
  amountMinor: number;
  currency: Currency;
  reason: string;
}): Promise<void> {
  const { orderId, amountMinor, currency, reason } = params;
  const message = `По заказу #${orderId} оформлен возврат ${formatAmount(
    amountMinor,
    currency,
  )}. Причина: ${reason}.`;
  await sendNotification(params.userId, 'order_refunded', message);
}

export async function listNotifications(
  userId: number,
  limit: number,
  offset: number,
): Promise<{ items: NotificationDto[]; total: number }> {
  const { rows } = await pool.query<NotificationRecord>(
    `SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC
     LIMIT $2 OFFSET $3`,
    [userId, limit, offset],
  );
  const { rows: countRows } = await pool.query<{ total: string }>(
    'SELECT count(*)::text AS total FROM notifications WHERE user_id = $1',
    [userId],
  );
  return { items: rows.map(toDto), total: Number(countRows[0].total) };
}
