import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Currency } from './money.js';

type PayPalOrder = {
  paypalOrderId: string;
  amountMinor: string;
  currency: Currency;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
};

export async function createPayPalOrder(db: PoolClient, orderId: number, totalMinor: string, currency: Currency) {
  const { rows: [order] } = await db.query<PayPalOrder>(
    `INSERT INTO paypal_orders (order_id, paypal_order_id, amount_minor, currency)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (order_id) DO UPDATE SET order_id = EXCLUDED.order_id
     RETURNING paypal_order_id AS "paypalOrderId", amount_minor AS "amountMinor", currency, status`,
    [orderId, randomBytes(16).toString('hex'), totalMinor, currency]
  );
  const amountMinor = Number(order.amountMinor);
  return { ...order, amountMinor, ...(order.currency === 'RUB' ? { amountKopecks: amountMinor } : {}) };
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

export async function capturePayPalOrder(db: PoolClient, orderId: number, paypalOrderId: string) {
  const result = await db.query(
    `UPDATE paypal_orders SET status = 'COMPLETED'
     WHERE order_id = $1 AND paypal_order_id = $2 AND status = 'APPROVED'`,
    [orderId, paypalOrderId]
  );
  return result.rowCount === 1;
}

export async function refundPayPalOrder(db: PoolClient, paypalOrderId: string, reason: string) {
  const { rowCount } = await db.query(
    `INSERT INTO refunds (order_id, provider, amount_minor, currency, reason)
     SELECT order_id, 'paypal', amount_minor, currency, $2 FROM paypal_orders
     WHERE paypal_order_id = $1 AND status = 'COMPLETED'`,
    [paypalOrderId, reason]
  );
  if (!rowCount) throw new Error('Captured PayPal order not found');
}
