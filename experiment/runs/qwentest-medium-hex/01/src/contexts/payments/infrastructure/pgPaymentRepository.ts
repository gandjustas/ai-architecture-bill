import { Database } from '../../../infrastructure/db';
import { Payment, PaymentMethod, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../application/ports';

interface PaymentRow {
  id: string;
  order_id: string;
  method: PaymentMethod;
  amount_kopecks: string;
  status: PaymentStatus;
  created_at: Date;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async create(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (id, order_id, method, amount_kopecks, status, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [payment.id, payment.orderId, payment.method, payment.amountKopecks, payment.status, payment.createdAt],
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map((row) => ({
      id: row.id,
      orderId: row.order_id,
      method: row.method,
      amountKopecks: Number(row.amount_kopecks),
      status: row.status,
      createdAt: row.created_at,
    }));
  }
}
