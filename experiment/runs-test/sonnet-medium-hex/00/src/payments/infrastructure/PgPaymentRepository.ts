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
  card_last4 TEXT NOT NULL,
  gateway_ref TEXT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL
)`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private pool: Pool) {}
  async save(p: Payment) {
    await this.pool.query(
      'INSERT INTO payments (id,order_id,user_id,amount_cents,status,card_last4,gateway_ref,failure_reason,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [p.id, p.orderId, p.userId, p.amountCents, p.status, p.cardLast4, p.gatewayRef, p.failureReason, p.createdAt]);
  }
  async findByOrder(orderId: string) {
    const r = await this.pool.query('SELECT * FROM payments WHERE order_id=$1 ORDER BY created_at', [orderId]);
    return r.rows.map((x): Payment => ({
      id: x.id, orderId: x.order_id, userId: x.user_id, amountCents: Number(x.amount_cents), status: x.status,
      cardLast4: x.card_last4, gatewayRef: x.gateway_ref, failureReason: x.failure_reason, createdAt: x.created_at
    }));
  }
}
