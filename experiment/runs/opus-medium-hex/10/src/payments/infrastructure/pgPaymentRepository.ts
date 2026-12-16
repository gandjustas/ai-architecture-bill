import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { Database } from '../../shared/infrastructure/database';
import { PaymentRepository } from '../application/ports';
import { Payment, PaymentMethod, PaymentStatus } from '../domain/payment';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  amount_minor: string; // BIGINT
  currency: Currency;
  method: PaymentMethod;
  status: PaymentStatus;
  card_last4: string | null;
  provider_reference: string | null;
  approval_url: string | null;
  provider_transaction_id: string | null;
  failure_reason: string | null;
  refunded_minor: string; // BIGINT
  created_at: Date;
  updated_at: Date;
}

function toDomain(row: PaymentRow): Payment {
  return Payment.restore({
    id: row.id,
    orderId: row.order_id,
    customerId: row.customer_id,
    amount: Money.of(Number(row.amount_minor), row.currency),
    method: row.method,
    status: row.status,
    cardLast4: row.card_last4,
    providerReference: row.provider_reference,
    approvalUrl: row.approval_url,
    providerTransactionId: row.provider_transaction_id,
    failureReason: row.failure_reason,
    refundedAmount: Money.of(Number(row.refunded_minor), row.currency),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string, options?: { forUpdate?: boolean }): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT * FROM payments.payments WHERE id = $1${options?.forUpdate ? ' FOR UPDATE' : ''}`,
      [id],
    );
    return rows[0] ? toDomain(rows[0]) : null;
  }

  /**
   * Успешных платежей на заказ может быть несколько (оплата частями); от переплаты
   * защищают проверка остатка под блокировкой заказа и правило агрегата Order.
   */
  async save(payment: Payment): Promise<void> {
    await this.db.query(
        `INSERT INTO payments.payments
           (id, order_id, customer_id, amount_minor, currency, method, status, card_last4,
            provider_reference, approval_url, provider_transaction_id, failure_reason, created_at, updated_at,
            refunded_minor)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           provider_transaction_id = EXCLUDED.provider_transaction_id,
           failure_reason = EXCLUDED.failure_reason,
           updated_at = EXCLUDED.updated_at,
           refunded_minor = EXCLUDED.refunded_minor`,
        [
          payment.id,
          payment.orderId,
          payment.customerId,
          payment.amount.amountMinor,
          payment.amount.currency,
          payment.method,
          payment.status,
          payment.cardLast4,
          payment.providerReference,
          payment.approvalUrl,
          payment.providerTransactionId,
          payment.failureReason,
          payment.createdAt,
          payment.updatedAt,
          payment.refundedAmount.amountMinor,
        ],
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      'SELECT * FROM payments.payments WHERE order_id = $1 ORDER BY created_at, id',
      [orderId],
    );
    return rows.map(toDomain);
  }
}
