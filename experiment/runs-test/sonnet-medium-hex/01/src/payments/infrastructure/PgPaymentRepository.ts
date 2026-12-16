import { Pool } from 'pg';
import { PaymentRepository } from '../application/ports';
import { Payment } from '../domain/Payment';

export const paymentsSchema = `
CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY,
  order_id UUID NOT NULL,
  user_id UUID NOT NULL,
  amount_cents BIGINT NOT NULL,
  status TEXT NOT NULL,
  card_last4 TEXT,
  gateway_ref TEXT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS detail TEXT;
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private pool: Pool) {}
  async save(p: Payment) {
    await this.pool.query(
      'INSERT INTO payments (id,order_id,user_id,amount_cents,status,card_last4,gateway_ref,failure_reason,created_at,method,detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [p.id, p.orderId, p.userId, p.amountCents, p.status, p.method === 'card' ? p.detail : null, p.gatewayRef, p.failureReason, p.createdAt, p.method, p.detail]);
  }
  async findByOrder(orderId: string) {
    const r = await this.pool.query('SELECT * FROM payments WHERE order_id=$1 ORDER BY created_at', [orderId]);
    return r.rows.map((x): Payment => ({
      id: x.id, orderId: x.order_id, userId: x.user_id, amountCents: Number(x.amount_cents), status: x.status,
      method: x.method, detail: x.detail ?? x.card_last4, gatewayRef: x.gateway_ref, failureReason: x.failure_reason, createdAt: x.created_at
    }));
  }
}
