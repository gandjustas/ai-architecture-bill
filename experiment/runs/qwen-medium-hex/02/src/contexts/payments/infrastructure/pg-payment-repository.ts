import { Pool } from 'pg';
import { Payment, PaymentMethod, PaymentStatus } from '../domain/payment';
import { PaymentRepository } from '../application/ports/payment-repository';

type PaymentRow = {
  id: string;
  order_id: string;
  amount_kopecks: string;
  method: string;
  provider_reference: string | null;
  status: string;
  created_at: Date;
};

function toDomain(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: Number(row.amount_kopecks),
    method: row.method as PaymentMethod,
    providerReference: row.provider_reference,
    status: row.status as PaymentStatus,
    createdAt: row.created_at,
  };
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async add(payment: Payment): Promise<void> {
    await this.pool.query(
      'INSERT INTO payments (id, order_id, amount_kopecks, method, provider_reference, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [
        payment.id,
        payment.orderId,
        payment.amountKopecks,
        payment.method,
        payment.providerReference,
        payment.status,
        payment.createdAt,
      ]
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const { rows } = await this.pool.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at DESC',
      [orderId]
    );
    return rows.map(toDomain);
  }
}
