import type { Queryable } from '../../infrastructure/database';
import type { Payment, PaymentsRepository, Refund } from '../ports';

type PaymentRow = Omit<Payment, 'amountKopecks'> & { amountKopecks: string };

export class PostgresPayments implements PaymentsRepository {
  constructor(private readonly db: Queryable) {}

  async insert(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (order_id, amount_kopecks, method, reference) VALUES ($1, $2, $3, $4)',
      [payment.orderId, payment.amountKopecks, payment.method, payment.reference],
    );
  }

  async findByOrderId(orderId: string): Promise<Payment | null> {
    const result = await this.db.query<PaymentRow>(
      `SELECT order_id AS "orderId", amount_kopecks AS "amountKopecks", method, reference
       FROM payments WHERE order_id = $1`,
      [orderId],
    );
    const payment = result.rows[0];
    return payment ? { ...payment, amountKopecks: Number(payment.amountKopecks) } : null;
  }

  async insertRefund(refund: Refund): Promise<void> {
    await this.db.query(
      'INSERT INTO refunds (order_id, amount_kopecks, reference) VALUES ($1, $2, $3)',
      [refund.orderId, refund.amountKopecks, refund.reference],
    );
  }
}
