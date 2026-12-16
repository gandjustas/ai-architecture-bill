import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { toSafeInteger } from '../../platform/db/pgUtils';
import { parseCurrency } from '../../shared/domain/Currency';
import type { Page } from '../../shared/domain/Page';
import type { CardBrand } from '../domain/CardDetails';
import {
  Payment,
  type PaymentInstrument,
  type PaymentMethod,
  type PaymentRefundData,
  type PaymentStatus,
} from '../domain/Payment';
import type { PaymentFilter, PaymentRepository } from '../domain/PaymentRepository';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  order_region: string | null;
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
  created_at: Date;
  updated_at: Date;
}

interface PaymentRefundRow {
  payment_id: string;
  operation_id: string;
  provider_refund_id: string;
  amount_minor: string;
  reason: string;
  refunded_at: Date;
}

const COLUMNS = `id, order_id, customer_id, amount_minor, currency, method, status, card_brand, card_last4,
  paypal_checkout_id, paypal_approval_url, payer_email, provider_transaction_id, decline_reason,
  created_at, updated_at, order_region`;

/** Возвраты по платежу хранятся в payments.payment_refunds и только добавляются. */
export class PgPaymentRepository implements PaymentRepository {
  constructor(private readonly db: SqlExecutor) {}

  async add(payment: Payment): Promise<void> {
    const s = payment.toSnapshot();
    const i = s.instrument;
    await this.db.query(
      `INSERT INTO payments.payments (${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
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
        s.createdAt,
        s.updatedAt,
        s.orderRegion,
      ],
    );
    await this.saveRefunds(s.id, s.refunds);
  }

  /** Меняются только статус, результат и возвраты; способ оплаты, сумма, валюта и регион заказа неизменны. */
  async update(payment: Payment): Promise<void> {
    const s = payment.toSnapshot();
    const payerEmail = s.instrument.method === 'paypal' ? s.instrument.payerEmail : null;
    await this.db.query(
      `UPDATE payments.payments
          SET status = $2, provider_transaction_id = $3, decline_reason = $4, payer_email = $5, updated_at = $6
        WHERE id = $1`,
      [s.id, s.status, s.providerTransactionId, s.declineReason, payerEmail, s.updatedAt],
    );
    await this.saveRefunds(s.id, s.refunds);
  }

  async findById(paymentId: string): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments.payments WHERE id = $1`, [paymentId]);
    const [payment] = await this.hydrate(rows);
    return payment ?? null;
  }

  async lockById(paymentId: string): Promise<Payment | null> {
    const rows = await this.db.query<PaymentRow>(`SELECT ${COLUMNS} FROM payments.payments WHERE id = $1 FOR UPDATE`, [
      paymentId,
    ]);
    const [payment] = await this.hydrate(rows);
    return payment ?? null;
  }

  async findByOrderId(orderId: string): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments.payments WHERE order_id = $1 ORDER BY created_at, id`,
      [orderId],
    );
    return this.hydrate(rows);
  }

  async list(filter: PaymentFilter, page: Page): Promise<Payment[]> {
    const rows = await this.db.query<PaymentRow>(
      `SELECT ${COLUMNS} FROM payments.payments
        WHERE ($1::uuid IS NULL OR order_id = $1::uuid)
          AND ($2::uuid IS NULL OR customer_id = $2::uuid)
          AND ($3::text IS NULL OR order_region = $3::text)
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5`,
      [filter.orderId ?? null, filter.customerId ?? null, filter.orderRegion ?? null, page.limit, page.offset],
    );
    return this.hydrate(rows);
  }

  private async saveRefunds(paymentId: string, refunds: readonly PaymentRefundData[]): Promise<void> {
    if (refunds.length === 0) return;
    await this.db.query(
      `INSERT INTO payments.payment_refunds (payment_id, operation_id, provider_refund_id, amount_minor, reason, refunded_at)
       SELECT $1::uuid, * FROM unnest($2::text[], $3::text[], $4::bigint[], $5::text[], $6::timestamptz[])
       ON CONFLICT (payment_id, operation_id) DO NOTHING`,
      [
        paymentId,
        refunds.map((r) => r.operationId),
        refunds.map((r) => r.refundId),
        refunds.map((r) => r.amountMinor),
        refunds.map((r) => r.reason),
        refunds.map((r) => r.refundedAt),
      ],
    );
  }

  private async hydrate(rows: readonly PaymentRow[]): Promise<Payment[]> {
    if (rows.length === 0) return [];
    const refundRows = await this.db.query<PaymentRefundRow>(
      `SELECT payment_id, operation_id, provider_refund_id, amount_minor, reason, refunded_at
         FROM payments.payment_refunds WHERE payment_id = ANY($1::uuid[])
        ORDER BY payment_id, refunded_at, operation_id`,
      [rows.map((row) => row.id)],
    );
    const refundsByPayment = new Map<string, PaymentRefundData[]>();
    for (const row of refundRows) {
      const list = refundsByPayment.get(row.payment_id) ?? [];
      list.push({
        operationId: row.operation_id,
        refundId: row.provider_refund_id,
        amountMinor: toSafeInteger(row.amount_minor, 'payments.payment_refunds.amount_minor'),
        reason: row.reason,
        refundedAt: row.refunded_at,
      });
      refundsByPayment.set(row.payment_id, list);
    }
    return rows.map((row) => toDomain(row, refundsByPayment.get(row.id) ?? []));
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

function toDomain(row: PaymentRow, refunds: readonly PaymentRefundData[]): Payment {
  return Payment.restore({
    id: row.id,
    orderId: row.order_id,
    customerId: row.customer_id,
    orderRegion: row.order_region,
    amountMinor: toSafeInteger(row.amount_minor, 'payments.payments.amount_minor'),
    currency: parseCurrency(row.currency, 'payments.payments.currency'),
    status: row.status,
    instrument: toInstrument(row),
    providerTransactionId: row.provider_transaction_id,
    declineReason: row.decline_reason,
    refunds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
