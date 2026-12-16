import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { isUniqueViolation, toSafeInteger } from '../../platform/db/pgUtils';
import { parseCurrency } from '../../shared/domain/Currency';
import type { CardBrand } from '../domain/CardDetails';
import { OrderAlreadyPaidError } from '../domain/errors';
import { Payment, type PaymentInstrument, type PaymentMethod, type PaymentStatus } from '../domain/Payment';
import type { PaymentFilter, PaymentRepository } from '../domain/PaymentRepository';
import type { Page } from '../../shared/domain/Page';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  amount_minor: string;
  currency: string;
  method: PaymentMethod;
  status: PaymentStatus;
  card_brand: CardBrand | null;
  card_last4: string | null;
  paypal_checkout_id: string | null;
  paypal_approval_url: string | null;
  payer_email: string | null;
  provider_transaction_id: string | null;
  decline_reason: string | null;
  refund_id: string | null;
  refunded_at: Date | null;
  refund_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, order_id, customer_id, amount_minor, currency, method, status, card_brand, card_last4,
  paypal_checkout_id, paypal_approval_url, payer_email, provider_transaction_id, decline_reason,
  refund_id, refunded_at, refund_reason, created_at, updated_at`;

export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async add(payment: Payment): Promise<void> {
    const s = payment.toSnapshot();
    const i = s.instrument;
    await this.guardSingleSuccess(s.orderId, () =>
      this.db.query(
        `INSERT INTO payments.payments (${COLUMNS})
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          s.id,
          s.orderId,
          s.customerId,
          s.amountMinor,
          s.currency,
          i.method,
          s.status,
          i.method === 'card' ? i.brand : null,
          i.method === 'card' ? i.last4 : null,
          i.method === 'paypal' ? i.checkoutId : null,
          i.method === 'paypal' ? i.approvalUrl : null,
          i.method === 'paypal' ? i.payerEmail : null,
          s.providerTransactionId,
          s.declineReason,
          s.refundId,
          s.refundedAt,
          s.refundReason,
          s.createdAt,
          s.updatedAt,
        ],
      ),
    );
  }

  /** Меняются только статус и результат; способ оплаты, сумма и валюта неизменны. */
  async update(payment: Payment): Promise<void> {
    const s = payment.toSnapshot();
    const payerEmail = s.instrument.method === 'paypal' ? s.instrument.payerEmail : null;
    await this.guardSingleSuccess(s.orderId, () =>
      this.db.query(
        `UPDATE payments.payments
            SET status = $2, provider_transaction_id = $3, decline_reason = $4, payer_email = $5,
                refund_id = $6, refunded_at = $7, refund_reason = $8, updated_at = $9
          WHERE id = $1`,
        [
          s.id,
          s.status,
          s.providerTransactionId,
          s.declineReason,
          payerEmail,
          s.refundId,
          s.refundedAt,
          s.refundReason,
          s.updatedAt,
        ],
      ),
    );
  }

  async findById(paymentId: string): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments.payments WHERE id = $1`, [paymentId]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async lockById(paymentId: string): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments.payments WHERE id = $1 FOR UPDATE`, [
      paymentId,
    ]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments.payments WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    return rows.map(toDomain);
  }

  async list(filter: PaymentFilter, page: Page): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments.payments
        WHERE ($1::uuid IS NULL OR order_id = $1::uuid)
          AND ($2::uuid IS NULL OR customer_id = $2::uuid)
        ORDER BY created_at DESC, id DESC
        LIMIT $3 OFFSET $4`,
      [filter.orderId ?? null, filter.customerId ?? null, page.limit, page.offset],
    );
    return rows.map(toDomain);
  }

  private async guardSingleSuccess(orderId: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error) {
      if (isUniqueViolation(error, 'payments_one_success_per_order')) throw new OrderAlreadyPaidError(orderId);
      throw error;
    }
  }
}

function toInstrument(row: PaymentRow): PaymentInstrument {
  if (row.method === 'card') {
    if (!row.card_brand || !row.card_last4) throw new Error(`Payment ${row.id}: card details are missing`);
    return { method: 'card', brand: row.card_brand, last4: row.card_last4 };
  }
  if (!row.paypal_checkout_id || !row.paypal_approval_url) {
    throw new Error(`Payment ${row.id}: PayPal details are missing`);
  }
  return {
    method: 'paypal',
    checkoutId: row.paypal_checkout_id,
    approvalUrl: row.paypal_approval_url,
    payerEmail: row.payer_email,
  };
}

function toDomain(row: PaymentRow): Payment {
  return Payment.restore({
    id: row.id,
    orderId: row.order_id,
    customerId: row.customer_id,
    amountMinor: toSafeInteger(row.amount_minor, 'payments.payments.amount_minor'),
    currency: parseCurrency(row.currency, 'payments.payments.currency'),
    status: row.status,
    instrument: toInstrument(row),
    providerTransactionId: row.provider_transaction_id,
    declineReason: row.decline_reason,
    refundId: row.refund_id,
    refundedAt: row.refunded_at,
    refundReason: row.refund_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
