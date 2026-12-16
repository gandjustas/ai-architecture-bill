import { Currency } from '../../../shared/currency';
import { Database } from '../../../infrastructure/db';
import { Payment, PaymentMethod, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../application/ports';

interface PaymentRow {
  id: string;
  order_id: string;
  method: PaymentMethod;
  provider_ref: string;
  amount_kopecks: string;
  currency: Currency;
  status: PaymentStatus;
  created_at: Date;
}

function toPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    method: row.method,
    providerRef: row.provider_ref,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
  };
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async create(payment: Payment): Promise<void> {
    await this.db.query(
      'INSERT INTO payments (id, order_id, method, provider_ref, amount_kopecks, currency, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [
        payment.id,
        payment.orderId,
        payment.method,
        payment.providerRef,
        payment.amountKopecks,
        payment.currency,
        payment.status,
        payment.createdAt,
      ],
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const { rows } = await this.db.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map(toPayment);
  }

  async findSuccessfulByOrder(orderId: string): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>(
      "SELECT * FROM payments WHERE order_id = $1 AND status = 'succeeded' ORDER BY created_at, id LIMIT 1",
      [orderId],
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }
}
