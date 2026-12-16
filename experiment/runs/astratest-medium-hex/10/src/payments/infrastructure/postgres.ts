import type { Pool, PoolClient } from 'pg'
import type { PaymentEntry, PaymentReader } from '../history'
import type { CapturedPayment, PaymentRepository } from '../application'

export class PgPayments implements PaymentRepository, PaymentReader {
  constructor(private db: PoolClient | Pool) {}
  async list(region: string | null) {
    const result = await this.db.query<PaymentEntry>(`
      SELECT p.id AS "paymentId", p.order_id AS "orderId", p.method, p.amount_kopecks::float8 AS "minorUnits",
             p.currency, COALESCE(sum(r.returned_kopecks),0)::float8 AS "refundedKopecks",
             COALESCE(sum(r.returned_kopecks),0)=p.amount_kopecks AS refunded
      FROM payments p JOIN order_delivery_regions o USING(order_id) LEFT JOIN refunds r ON r.payment_id=p.id
      WHERE o.delivery_region=$1 GROUP BY p.id ORDER BY p.order_id,p.id`, [region])
    return result.rows
  }
  async refundablePayments(orderId: string) {
    const result = await this.db.query<CapturedPayment & {paymentId:string}>(
      `SELECT p.id AS "paymentId",method,currency,(amount_kopecks-COALESCE(sum(r.returned_kopecks),0))::float8 AS "minorUnits"
       FROM payments p LEFT JOIN refunds r ON r.payment_id=p.id WHERE p.order_id=$1 GROUP BY p.id ORDER BY p.id`, [orderId])
    return result.rows
  }
  async recordPayment(orderId: string, payment: CapturedPayment) {
    const result = await this.db.query<{id:string}>('INSERT INTO payments(order_id,method,amount_kopecks,currency) VALUES ($1,$2,$3,$4) RETURNING id',
      [orderId, payment.method, payment.minorUnits, payment.currency])
    return result.rows[0].id
  }
  async recordRefund(paymentId: string, reference: string, amount: number, reason: string, returnId?: string) {
    await this.db.query('INSERT INTO refunds(payment_id,provider_reference,returned_kopecks,reason,item_return_id) VALUES ($1,$2,$3,$4,$5)',
      [paymentId,reference,amount,reason,returnId])
  }
}
