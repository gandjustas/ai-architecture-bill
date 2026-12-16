import type { Pool } from 'pg';
import type { PaymentsRepository } from '../../contexts/payments/ports/paymentRepository.js';
import type { Payment, PaymentMethod, PaymentStatus } from '../../contexts/payments/domain/payment.js';
import type { Currency } from '../../shared/currency.js';
import type { TransactionHandle } from '../../shared/transaction.js';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string | number;
  currency: string;
  method: string;
  status: string;
  card_last4: string | null;
  provider_ref: string | null;
  created_at: Date;
  updated_at: Date;
}

function rowToPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    orderId: row.order_id,
    amountKopecks: Number(row.amount_kopecks),
    currency: row.currency as Currency,
    method: row.method as PaymentMethod,
    status: row.status as PaymentStatus,
    cardLast4: row.card_last4,
    providerRef: row.provider_ref,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PgPaymentsRepository implements PaymentsRepository {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  async create(
    input: {
      orderId: string;
      amountKopecks: number;
      currency: Currency;
      method: PaymentMethod;
      status?: PaymentStatus;
      cardLast4?: string | null;
      providerRef?: string | null;
    },
    exec?: TransactionHandle,
  ): Promise<Payment> {
    const res = await this.exec(exec).query<PaymentRow>(
      `INSERT INTO payments (order_id, amount_kopecks, currency, method, status, card_last4, provider_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [input.orderId, input.amountKopecks, input.currency, input.method, input.status ?? 'pending', input.cardLast4 ?? null, input.providerRef ?? null],
    );
    const row = res.rows[0];
    if (!row) throw new Error('failed to create payment');
    return rowToPayment(row);
  }

  async updateStatus(
    id: string,
    status: PaymentStatus,
    fields?: { cardLast4?: string | null; providerRef?: string | null },
    exec?: TransactionHandle,
  ): Promise<Payment> {
    const sets = ['status = $2', 'updated_at = now()'];
    const params: unknown[] = [id, status];
    let i = 3;
    if (fields?.cardLast4 !== undefined) {
      sets.push(`card_last4 = $${i++}`);
      params.push(fields.cardLast4);
    }
    if (fields?.providerRef !== undefined) {
      sets.push(`provider_ref = $${i++}`);
      params.push(fields.providerRef);
    }
    const res = await this.exec(exec).query<PaymentRow>(
      `UPDATE payments SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      params,
    );
    const row = res.rows[0];
    if (!row) throw new Error('payment not found');
    return rowToPayment(row);
  }

  async findById(id: string, exec?: TransactionHandle): Promise<Payment | null> {
    const res = await this.exec(exec).query<PaymentRow>('SELECT * FROM payments WHERE id = $1', [id]);
    return res.rows[0] ? rowToPayment(res.rows[0]) : null;
  }

  async findByOrderId(orderId: string, exec?: TransactionHandle): Promise<Payment[]> {
    const res = await this.exec(exec).query<PaymentRow>(
      'SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at ASC',
      [orderId],
    );
    return res.rows.map(rowToPayment);
  }
}
