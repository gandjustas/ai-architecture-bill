import { Pool } from 'pg';
import { Payment } from '../../../domain/payments/payment';
import { PaymentRepository } from '../../../domain/payments/ports';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_cents: number;
  status: Payment['status'];
  card_last4: string;
  created_at: Date;
}

function mapRow(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountCents: row.amount_cents,
    status: row.status,
    cardLast4: row.card_last4,
    createdAt: row.created_at,
  };
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async save(payment: Payment): Promise<void> {
    await this.pool.query(
      `INSERT INTO payments (id, order_id, amount_cents, status, card_last4, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [payment.id, payment.orderId, payment.amountCents, payment.status, payment.cardLast4, payment.createdAt],
    );
  }

  async findByOrder(orderId: string): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return result.rows.map(mapRow);
  }
}