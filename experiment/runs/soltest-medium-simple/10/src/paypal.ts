import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Currency } from './money.js';

type PayPalOrder = {
  paypalOrderId: string;
  status: 'CREATED' | 'APPROVED';
};

export async function createPayPalOrder(db: PoolClient, orderId: number, amountMinor: number, currency: Currency) {
  const { rows: [existing] } = await db.query<PayPalOrder>(
    `SELECT paypal_order_id AS "paypalOrderId", status FROM paypal_orders
     WHERE order_id = $1 AND amount_minor = $2 AND status IN ('CREATED', 'APPROVED')`,
    [orderId, amountMinor]
  );
  const order = existing ?? (await db.query<PayPalOrder>(
    `INSERT INTO paypal_orders (order_id, paypal_order_id, amount_minor, currency)
     VALUES ($1, $2, $3, $4)
     RETURNING paypal_order_id AS "paypalOrderId", status`,
    [orderId, randomBytes(16).toString('hex'), amountMinor, currency]
  )).rows[0];
  return { ...order, currency, amountMinor, ...(currency === 'RUB' ? { amountKopecks: amountMinor } : {}) };
}

export async function approvePayPalOrder(db: PoolClient, orderId: number, paypalOrderId: string) {
  const { rows: [order] } = await db.query<{ paypalOrderId: string; status: 'APPROVED' }>(
    `UPDATE paypal_orders SET status = 'APPROVED'
     WHERE order_id = $1 AND paypal_order_id = $2 AND status IN ('CREATED', 'APPROVED')
     RETURNING paypal_order_id AS "paypalOrderId", status`,
    [orderId, paypalOrderId]
  );
  return order;
}

export async function capturePayPalOrder(db: PoolClient, orderId: number, paypalOrderId: string, remainingMinor: number) {
  const { rows: [payment] } = await db.query<{ amount_minor: string }>(
    `UPDATE paypal_orders SET status = 'COMPLETED'
     WHERE order_id = $1 AND paypal_order_id = $2 AND status = 'APPROVED' AND amount_minor <= $3
     RETURNING amount_minor`,
    [orderId, paypalOrderId, remainingMinor]
  );
  return payment ? Number(payment.amount_minor) : undefined;
}

export async function refundPayPalPayment(db: PoolClient, paymentId: string, amountMinor: number, reason: string | null) {
  const { rowCount } = await db.query(
    `INSERT INTO refunds (order_id, provider, payment_id, amount_minor, currency, reason)
     SELECT order_id, 'paypal', paypal_order_id, $2, currency, $3 FROM paypal_orders
     WHERE paypal_order_id = $1 AND status = 'COMPLETED'`,
    [paymentId, amountMinor, reason]
  );
  if (!rowCount) throw new Error('Captured PayPal payment not found');
}
