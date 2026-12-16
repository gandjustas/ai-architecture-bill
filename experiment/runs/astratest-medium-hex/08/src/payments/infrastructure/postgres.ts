import type { Pool, PoolClient } from 'pg'
import type { PaymentEntry, PaymentReader } from '../history'
import type { CapturedPayment, PaymentRepository } from '../application'

export class PgPayments implements PaymentRepository, PaymentReader {
  constructor(private db: PoolClient | Pool) {}
  async list() {
    const result = await this.db.query<PaymentEntry>(`
      SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method, p.amount_kopecks::float8 AS "minorUnits",
             p.currency, r.payment_id IS NOT NULL AS refunded
      FROM payments p LEFT JOIN refunds r ON r.payment_id=p.id ORDER BY p.order_id,p.id`)
    return result.rows
  }
  async findPayments(orderId: string) {
    const result = await this.db.query<CapturedPayment & {paymentId:string}>(
      'SELECT id AS "paymentId",method,currency,amount_kopecks::float8 AS "minorUnits" FROM payments WHERE order_id=$1 ORDER BY id', [orderId])
    return result.rows
  }
  async recordPayment(orderId: string, payment: CapturedPayment) {
    const result = await this.db.query<{id:string}>('INSERT INTO payments(order_id,method,amount_kopecks,currency) VALUES ($1,$2,$3,$4) RETURNING id',
      [orderId, payment.method, payment.minorUnits, payment.currency])
    return result.rows[0].id
  }
  async recordRefund(paymentId: string, reference: string, reason: string) {
    await this.db.query('INSERT INTO refunds(payment_id,provider_reference,reason) VALUES ($1,$2,$3)', [paymentId, reference, reason])
  }
}
