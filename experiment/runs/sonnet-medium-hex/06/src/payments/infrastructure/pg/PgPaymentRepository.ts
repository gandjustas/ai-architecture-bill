import { Database } from '../../../shared/infrastructure/pg/Database';
import { PaymentRepository } from '../../application/ports/ports';
import { Payment } from '../../domain/Payment';
import { Refund } from '../../domain/Refund';

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async insert(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, user_id, amount_kopecks, currency, method, status, payer_ref,
                             transaction_id, failure_reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [p.id, p.orderId, p.userId, p.amountKopecks, p.currency, p.method, p.status, p.payerRef,
       p.transactionId, p.failureReason, p.createdAt]);
  }

  async findSucceededByOrder(orderId: string): Promise<Payment | null> {
    const rows = await this.db.query(
      `SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' LIMIT 1`, [orderId]);
    const r = rows[0];
    return r ? Payment.restore({
      id: r.id, orderId: r.order_id, userId: r.user_id, amountKopecks: Number(r.amount_kopecks), currency: r.currency,
      method: r.method, status: r.status, payerRef: r.payer_ref, transactionId: r.transaction_id,
      failureReason: r.failure_reason, createdAt: r.created_at,
    }) : null;
  }

  async findAll(): Promise<Payment[]> {
    return (await this.db.query('SELECT * FROM payments ORDER BY created_at DESC')).map(this.toPayment);
  }

  async findByUser(userId: string): Promise<Payment[]> {
    return (await this.db.query(
      'SELECT * FROM payments WHERE user_id = $1 ORDER BY created_at DESC', [userId])).map(this.toPayment);
  }

  private toPayment = (r: any): Payment => Payment.restore({
    id: r.id, orderId: r.order_id, userId: r.user_id, amountKopecks: Number(r.amount_kopecks),
    currency: r.currency, method: r.method, status: r.status, payerRef: r.payer_ref,
    transactionId: r.transaction_id, failureReason: r.failure_reason, createdAt: r.created_at,
  });

  async insertRefund(f: Refund): Promise<void> {
    await this.db.query(
      `INSERT INTO refunds (id, payment_id, order_id, amount_kopecks, currency, method, status,
                            transaction_id, failure_reason, cancellation_reason, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [f.id, f.paymentId, f.orderId, f.amountKopecks, f.currency, f.method, f.status,
       f.transactionId, f.failureReason, f.cancellationReason, f.createdAt]);
  }

  async hasSucceededRefund(orderId: string): Promise<boolean> {
    const rows = await this.db.query(
      `SELECT 1 FROM refunds WHERE order_id = $1 AND status = 'succeeded' LIMIT 1`, [orderId]);
    return rows.length > 0;
  }

  async hasSucceededForOrder(orderId: string): Promise<boolean> {
    const rows = await this.db.query(
      `SELECT 1 FROM payments WHERE order_id = $1 AND status = 'succeeded' LIMIT 1`, [orderId]);
    return rows.length > 0;
  }
}
