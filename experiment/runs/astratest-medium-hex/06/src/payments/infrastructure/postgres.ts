import type { Pool, PoolClient } from 'pg'
import type { PaymentEntry, PaymentReader } from '../history'
import type { CapturedPayment, PaymentRepository } from '../application'

export class PgPayments implements PaymentRepository, PaymentReader {
  constructor(private db: PoolClient | Pool) {}
  async list() {
    const result = await this.db.query<PaymentEntry>(`
      SELECT p.order_id AS "orderId", p.method, p.amount_kopecks::float8 AS "minorUnits",
             p.currency, r.order_id IS NOT NULL AS refunded
      FROM payments p LEFT JOIN refunds r USING(order_id) ORDER BY p.order_id`)
    return result.rows
  }
  async findPayment(orderId: string) {
    const result = await this.db.query<CapturedPayment>(
      'SELECT method,currency,amount_kopecks::float8 AS "minorUnits" FROM payments WHERE order_id=$1', [orderId])
    return result.rows[0]
  }
  async recordPayment(orderId: string, payment: CapturedPayment) {
    await this.db.query('INSERT INTO payments(order_id,method,amount_kopecks,currency) VALUES ($1,$2,$3,$4)',
      [orderId, payment.method, payment.minorUnits, payment.currency])
  }
  async recordRefund(orderId: string, reference: string, reason: string) {
    await this.db.query('INSERT INTO refunds(order_id,provider_reference,reason) VALUES ($1,$2,$3)', [orderId, reference, reason])
  }
}
