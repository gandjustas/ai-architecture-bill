import type { PoolClient } from 'pg'
import type { CapturedPayment, PaymentRepository } from '../application'

export class PgPayments implements PaymentRepository {
  constructor(private db: PoolClient) {}
  async findPayment(orderId: string) {
    const result = await this.db.query<CapturedPayment>(
      'SELECT method,currency,amount_kopecks::float8 AS "minorUnits" FROM payments WHERE order_id=$1', [orderId])
    return result.rows[0]
  }
  async recordPayment(orderId: string, payment: CapturedPayment) {
    await this.db.query('INSERT INTO payments(order_id,method,amount_kopecks,currency) VALUES ($1,$2,$3,$4)',
      [orderId, payment.method, payment.minorUnits, payment.currency])
  }
  async recordRefund(orderId: string, reference: string) {
    await this.db.query('INSERT INTO refunds(order_id,provider_reference) VALUES ($1,$2)', [orderId, reference])
  }
}
