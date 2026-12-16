import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { isUniqueViolation, toSafeInteger } from '../../platform/db/pgUtils';
import type { CardBrand } from '../domain/CardDetails';
import { OrderAlreadyPaidError } from '../domain/errors';
import { Payment, type PaymentStatus } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';

interface PaymentRow {
  id: string;
  order_id: string;
  amount_kopecks: string;
  status: PaymentStatus;
  card_brand: CardBrand;
  card_last4: string;
  provider_transaction_id: string | null;
  decline_reason: string | null;
  created_at: Date;
}

const COLUMNS =
  'id, order_id, amount_kopecks, status, card_brand, card_last4, provider_transaction_id, decline_reason, created_at';

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async add(payment: Payment): Promise<void> {
    const s = payment.toSnapshot();
    try {
      await this.db.query(`INSERT INTO payments.payments (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [
        s.id,
        s.orderId,
        s.amountKopecks,
        s.status,
        s.cardBrand,
        s.cardLast4,
        s.providerTransactionId,
        s.declineReason,
        s.createdAt,
      ]);
    } catch (error) {
      if (isUniqueViolation(error, 'payments_one_success_per_order')) throw new OrderAlreadyPaidError(s.orderId);
      throw error;
    }
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments.payments WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    return rows.map((row) =>
      Payment.restore({
        id: row.id,
        orderId: row.order_id,
        amountKopecks: toSafeInteger(row.amount_kopecks, 'payments.payments.amount_kopecks'),
        status: row.status,
        cardBrand: row.card_brand,
        cardLast4: row.card_last4,
        providerTransactionId: row.provider_transaction_id,
        declineReason: row.decline_reason,
        createdAt: row.created_at,
      }),
    );
  }
}
