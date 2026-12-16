import type { Queryable } from '../../infrastructure/database';
import type { Payment, PaymentsRepository } from '../ports';

export class PostgresPayments implements PaymentsRepository {
  constructor(private readonly db: Queryable) {}

  async insert(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (order_id, amount_kopecks, method, reference) VALUES ($1, $2, $3, $4)',
      [payment.orderId, payment.amountKopecks, payment.method, payment.reference],
    );
  }
}
