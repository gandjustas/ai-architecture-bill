import { Pool } from 'pg';
import { Payment, PaymentMethod } from '../../../domain/payments/payment';
import { PaymentRepository } from '../../../domain/payments/ports';
import { Currency } from '../../../domain/shared/currency';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_cents: number;
  currency: Currency;
  status: Payment['status'];
  method: PaymentMethod;
  details: string;
  created_at: Date;
}

function mapRow(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountCents: row.amount_cents,
    currency: row.currency,
    status: row.status,
    method: row.method,
    details: row.details,
    createdAt: row.created_at,
  };
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly pool: Pool) {}

  async save(payment: Payment): Promise<void> {
    await this.pool.query(
      `INSERT INTO payments (id, order_id, amount_cents, currency, status, method, details, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        payment.id,
        payment.orderId,
        payment.amountCents,
        payment.currency,
        payment.status,
        payment.method,
        payment.details,
        payment.createdAt,
      ],
    );
  }

  async findByOrder(orderId: string): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return result.rows.map(mapRow);
  }

  async findAll(): Promise<Payment[]> {
    const result = await this.pool.query<PaymentRow>(
      'SELECT * FROM payments ORDER BY created_at, id',
    );
    return result.rows.map(mapRow);
  }
}