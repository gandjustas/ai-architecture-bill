import { Database } from '../../../shared/infrastructure/pg/Database';
import { PaymentRepository } from '../../application/ports/ports';
import { Payment } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';

const toPayment = (r: any): Payment => Payment.restore({
  id: r.id, orderId: r.order_id, userId: r.user_id, amountKopecks: Number(r.amount_kopecks),
  currency: r.currency, orderRegion: r.order_region, method: r.method, status: r.status, payerRef: r.payer_ref,
  transactionId: r.transaction_id, failureReason: r.failure_reason, createdAt: r.created_at,
});

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async insert(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, user_id, amount_kopecks, currency, method, status, payer_ref,
                             transaction_id, failure_reason, created_at, order_region)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [p.id, p.orderId, p.userId, p.amountKopecks, p.currency, p.method, p.status, p.payerRef,
       p.transactionId, p.failureReason, p.createdAt, p.orderRegion]);
  }

  /** Блокировка до конца транзакции: платежи по одному заказу выполняются последовательно. */
  async lockOrder(orderId: string): Promise<void> {
    await this.db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [orderId]);
  }

  async sumSucceededForOrder(orderId: string): Promise<number> {
    const rows = await this.db.query(
      `SELECT COALESCE(SUM(amount_kopecks), 0) AS total FROM payments WHERE order_id = $1 AND status = 'succeeded'`,
      [orderId]);
    return Number(rows[0].total);
  }

  async findSucceededByOrder(orderId: string): Promise<Payment[]> {
    return (await this.db.query(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY created_at`, [orderId]))
      .map(toPayment);
  }

  async findAll(): Promise<Payment[]> {
    return (await this.db.query('SELECT * FROM payments ORDER BY created_at DESC')).map(toPayment);
  }

  async findByUser(userId: string): Promise<Payment[]> {
    return (await this.db.query(
      'SELECT * FROM payments WHERE user_id = $1 ORDER BY created_at DESC', [userId])).map(toPayment);
  }

  async findForSupport(userId: string, region: string): Promise<Payment[]> {
    return (await this.db.query(
      'SELECT * FROM payments WHERE order_region = $1 OR user_id = $2 ORDER BY created_at DESC', [region, userId]))
      .map(toPayment);
  }

  async insertRefund(f: Refund): Promise<void> {
    await this.db.query(
      `INSERT INTO refunds (id, payment_id, order_id, amount_kopecks, currency, method, status,
                            transaction_id, failure_reason, cancellation_reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [f.id, f.paymentId, f.orderId, f.amountKopecks, f.currency, f.method, f.status,
       f.transactionId, f.failureReason, f.cancellationReason, f.createdAt]);
  }

  async sumSucceededRefundsByPayment(orderId: string): Promise<Map<string, number>> {
    const rows = await this.db.query(
      `SELECT payment_id, SUM(amount_kopecks) AS total FROM refunds
       WHERE order_id = $1 AND status = 'succeeded' GROUP BY payment_id`, [orderId]);
    return new Map(rows.map(r => [r.payment_id as string, Number(r.total)]));
  }
}
