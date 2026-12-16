import { Pool } from 'pg';
import { PaymentRepository } from '../application/ports';
import { Payment, Refund } from '../domain/Payment';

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
ALTER TABLE payments ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS refunded_cents BIGINT NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE payments ALTER COLUMN card_last4 DROP NOT NULL;
CREATE TABLE IF NOT EXISTS refunds (
  id UUID PRIMARY KEY,
  payment_id UUID NOT NULL,
  order_id UUID NOT NULL,
  amount_cents BIGINT NOT NULL,
  method TEXT NOT NULL,
  gateway_ref TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'RUB';
ALTER TABLE refunds ADD COLUMN IF NOT EXISTS reason TEXT`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private pool: Pool) {}
  async save(p: Payment) {
    await this.pool.query(
      'INSERT INTO payments (id,order_id,user_id,amount_cents,status,card_last4,gateway_ref,failure_reason,created_at,method,detail,currency,region) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [p.id, p.orderId, p.userId, p.amountCents, p.status, p.method === 'card' ? p.detail : null, p.gatewayRef, p.failureReason, p.createdAt, p.method, p.detail, p.currency, p.region]);
  }
  async listSucceededByOrder(orderId: string) {
    return (await this.findByOrder(orderId)).filter((p) => p.status === 'succeeded');
  }
  async recordRefund(r: Refund) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const u = await c.query(
        "UPDATE payments SET refunded_cents = refunded_cents + $2, status = CASE WHEN refunded_cents + $2 >= amount_cents THEN 'refunded' ELSE status END WHERE id=$1 AND status='succeeded' AND refunded_cents + $2 <= amount_cents",
        [r.paymentId, r.amountCents]);
      if (u.rowCount !== 1) { await c.query('ROLLBACK'); return false; }
      await c.query('INSERT INTO refunds (id,payment_id,order_id,amount_cents,method,gateway_ref,created_at,currency,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [r.id, r.paymentId, r.orderId, r.amountCents, r.method, r.gatewayRef, r.createdAt, r.currency, r.reason]);
      await c.query('COMMIT');
      return true;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally { c.release(); }
  }
  findByOrder(orderId: string) { return this.load('WHERE order_id=$1', [orderId]); }
  listAll() { return this.load('', []); }
  listByUser(userId: string) { return this.load('WHERE user_id=$1', [userId]); }
  listByRegion(region: string) { return this.load('WHERE region=$1', [region]); }
  private async load(where: string, params: unknown[]) {
    const r = await this.pool.query(`SELECT * FROM payments ${where} ORDER BY created_at, id`, params);
    return r.rows.map((x): Payment => ({
      id: x.id, orderId: x.order_id, userId: x.user_id, amountCents: Number(x.amount_cents), currency: x.currency, region: x.region, status: x.status,
      method: x.method, detail: x.detail ?? x.card_last4, gatewayRef: x.gateway_ref, failureReason: x.failure_reason, refundedCents: Number(x.refunded_cents), createdAt: x.created_at
    }));
  }
}
