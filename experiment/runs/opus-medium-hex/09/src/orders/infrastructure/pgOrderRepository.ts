import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { parseRegion, Region } from '../../shared/domain/region';
import { Database } from '../../shared/infrastructure/database';
import { LockOptions, OrderRepository } from '../application/ports';
import { Order, OrderLine, OrderStatus, ReceivedPayment } from '../domain/order';
import { DiscountKind } from '../domain/discountPolicy';

interface OrderRow {
  id: string;
  customer_id: string;
  currency: Currency;
  status: OrderStatus;
  created_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
  discount_kind: DiscountKind | null;
  discount_percent: number | null;
  discount_minor: string | null; // BIGINT
  promo_code: string | null;
  delivery_region: string;
  delivery_city: string;
  delivery_street: string;
  delivery_postal_code: string | null;
}

interface OrderPaymentRow {
  order_id: string;
  payment_id: string;
  amount_minor: string; // BIGINT; валюта платежа = валюта заказа
  received_at: Date;
}

interface OrderLineRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_minor: string; // BIGINT; валюта позиции = валюта заказа
  quantity: number;
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string, options?: LockOptions): Promise<Order | null> {
    const rows = await this.db.query<OrderRow>(
      `SELECT * FROM orders.orders WHERE id = $1${options?.forUpdate ? ' FOR UPDATE' : ''}`,
      [id],
    );
    const [order] = await this.hydrate(rows);
    return order ?? null;
  }

  async listByCustomer(customerId: string): Promise<Order[]> {
    const rows = await this.db.query<OrderRow>(
      'SELECT * FROM orders.orders WHERE customer_id = $1 ORDER BY created_at DESC, id',
      [customerId],
    );
    return this.hydrate(rows);
  }

  async listByDeliveryRegion(region: Region): Promise<Order[]> {
    const rows = await this.db.query<OrderRow>(
      'SELECT * FROM orders.orders WHERE delivery_region = $1 ORDER BY created_at DESC, id',
      [region],
    );
    return this.hydrate(rows);
  }

  async save(order: Order): Promise<void> {
    await this.db.transaction(async () => {
      await this.db.query(
        `INSERT INTO orders.orders
           (id, customer_id, status, total_minor, currency, created_at, paid_at,
            assembly_started_at, delivered_at, cancelled_at, cancellation_reason,
            subtotal_minor, discount_kind, discount_percent, discount_minor, promo_code,
            delivery_region, delivery_city, delivery_street, delivery_postal_code)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           paid_at = EXCLUDED.paid_at,
           assembly_started_at = EXCLUDED.assembly_started_at,
           delivered_at = EXCLUDED.delivered_at,
           cancelled_at = EXCLUDED.cancelled_at,
           cancellation_reason = EXCLUDED.cancellation_reason`,
        [
          order.id,
          order.customerId,
          order.status,
          order.total.amountMinor,
          order.currency,
          order.createdAt,
          order.paidAt,
          order.assemblyStartedAt,
          order.deliveredAt,
          order.cancelledAt,
          order.cancellationReason,
          order.subtotal.amountMinor,
          order.discount?.kind ?? null,
          order.discount?.percent ?? null,
          order.discount?.amount.amountMinor ?? null,
          order.discount?.promoCode ?? null,
          order.deliveryAddress.region,
          order.deliveryAddress.city,
          order.deliveryAddress.street,
          order.deliveryAddress.postalCode,
        ],
      );
      // Позиции заказа неизменяемы: вставляются один раз.
      for (const line of order.lines) {
        await this.db.query(
          `INSERT INTO orders.order_lines (order_id, product_id, product_name, unit_price_minor, quantity)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (order_id, product_id) DO NOTHING`,
          [order.id, line.productId, line.productName, line.unitPrice.amountMinor, line.quantity],
        );
      }
      // Засчитанные платежи только добавляются.
      for (const payment of order.payments) {
        await this.db.query(
          `INSERT INTO orders.order_payments (order_id, payment_id, amount_minor, received_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (order_id, payment_id) DO NOTHING`,
          [order.id, payment.paymentId, payment.amount.amountMinor, payment.receivedAt],
        );
      }
    });
  }

  private async hydrate(rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];
    const lineRows = await this.db.query<OrderLineRow>(
      'SELECT * FROM orders.order_lines WHERE order_id = ANY($1::text[]) ORDER BY product_name, product_id',
      [rows.map((r) => r.id)],
    );
    const currencyByOrder = new Map(rows.map((r) => [r.id, r.currency]));
    const linesByOrder = new Map<string, OrderLine[]>();
    for (const row of lineRows) {
      const lines = linesByOrder.get(row.order_id) ?? [];
      lines.push({
        productId: row.product_id,
        productName: row.product_name,
        unitPrice: Money.of(Number(row.unit_price_minor), currencyByOrder.get(row.order_id)!),
        quantity: row.quantity,
      });
      linesByOrder.set(row.order_id, lines);
    }
    const paymentRows = await this.db.query<OrderPaymentRow>(
      'SELECT * FROM orders.order_payments WHERE order_id = ANY($1::text[]) ORDER BY received_at, payment_id',
      [rows.map((r) => r.id)],
    );
    const paymentsByOrder = new Map<string, ReceivedPayment[]>();
    for (const row of paymentRows) {
      const payments = paymentsByOrder.get(row.order_id) ?? [];
      payments.push({
        paymentId: row.payment_id,
        amount: Money.of(Number(row.amount_minor), currencyByOrder.get(row.order_id)!),
        receivedAt: row.received_at,
      });
      paymentsByOrder.set(row.order_id, payments);
    }
    return rows.map((row) =>
      Order.restore({
        id: row.id,
        customerId: row.customer_id,
        currency: row.currency,
        lines: linesByOrder.get(row.id) ?? [],
        // Скидка восстанавливается из БД как есть, а не пересчитывается по текущим правилам.
        discount:
          row.discount_kind && row.discount_minor !== null && row.discount_percent !== null
            ? {
                kind: row.discount_kind,
                percent: row.discount_percent,
                amount: Money.of(Number(row.discount_minor), row.currency),
                promoCode: row.promo_code,
              }
            : null,
        deliveryAddress: {
          region: parseRegion(row.delivery_region),
          city: row.delivery_city,
          street: row.delivery_street,
          postalCode: row.delivery_postal_code,
        },
        status: row.status,
        payments: paymentsByOrder.get(row.id) ?? [],
        createdAt: row.created_at,
        paidAt: row.paid_at,
        assemblyStartedAt: row.assembly_started_at,
        deliveredAt: row.delivered_at,
        cancelledAt: row.cancelled_at,
        cancellationReason: row.cancellation_reason,
      }),
    );
  }
}
