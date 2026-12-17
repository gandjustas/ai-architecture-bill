import { Pool } from 'pg';
import {
  Payment,
  PaymentSnapshot,
  PaymentStatus,
  PaymentMethod,
} from '../../../contexts/payments/domain/payment';
import { PaymentRepository } from '../../../contexts/payments/application/ports';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string;
  method: string;
  status: string;
  card_last4: string | null;
  payer_account: string | null;
  created_at: Date;
}

function toSnapshot(row: PaymentRow): PaymentSnapshot {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: Number(row.amount_kopecks),
    method: row.method as PaymentMethod,
    status: row.status as PaymentStatus,
    cardLast4: row.card_last4,
    paypalEmail: row.payer_account,
    createdAt: row.created_at,
  };
}

/** Infrastructure: реализация порта PaymentRepository. */
export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async save(payment: Payment): Promise<void> {
    await this.pool.query(
      `INSERT INTO payments (id, order_id, amount_kopecks, method, status, card_last4, payer_account, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status`,
      [
        payment.id,
        payment.orderId,
        payment.amountKopecks,
        payment.method,
        payment.status,
        payment.cardLast4,
        payment.paypalEmail,
        payment.createdAt,
      ]
    );
  }

  async findById(id: string): Promise<Payment | null> {
    const { rows } = await this.pool.query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    return rows[0] ? Payment.restore(toSnapshot(rows[0])) : null;
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const { rows } = await this.pool.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at',
      [orderId]
    );
    return rows.map((row) => Payment.restore(toSnapshot(row)));
  }
}
