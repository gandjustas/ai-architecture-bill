import type { Database } from '../../shared/infrastructure/Database';
import type { CardBrand } from '../domain/Card';
import { Payment, type PaymentStatus } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';

interface PaymentRow {
  id: string;
  order_id: string;
  payer_id: string;
  amount_kopecks: string;
  status: PaymentStatus;
  card_last4: string;
  card_brand: CardBrand;
  gateway_transaction_id: string | null;
  failure_reason: string | null;
  created_at: Date;
}

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: Database) {}

  async add(p: Payment): Promise<void> {
    await this.db.query(
      `INSERT INTO payments (id, order_id, payer_id, amount_kopecks, status, card_last4, card_brand, gateway_transaction_id, failure_reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [p.id, p.orderId, p.payerId, p.amountKopecks, p.status, p.cardLast4, p.cardBrand, p.gatewayTransactionId, p.failureReason, p.createdAt],
    );
  }

  async listByOrder(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>('SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at, id', [orderId]);
    return rows.map((r) =>
      Payment.restore({
        id: r.id,
        orderId: r.order_id,
        payerId: r.payer_id,
        amountKopecks: Number(r.amount_kopecks),
        status: r.status,
        cardLast4: r.card_last4,
        cardBrand: r.card_brand,
        gatewayTransactionId: r.gateway_transaction_id,
        failureReason: r.failure_reason,
        createdAt: r.created_at,
      }),
    );
  }
}
