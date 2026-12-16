import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { toSafeInteger } from '../../platform/db/pgUtils';
import { parseCurrency } from '../../shared/domain/Currency';
import type { Page } from '../../shared/domain/Page';
import type { DeliveryAddressData } from '../domain/DeliveryAddress';
import { isDiscountKind, type DiscountKind } from '../domain/Discount';
import {
  Order,
  type OrderItemData,
  type OrderPaymentData,
  type OrderReturnData,
  type OrderStatus,
} from '../domain/Order';
import type { OrderFilter, OrderRepository } from '../domain/repositories';

interface OrderRow {
  id: string;
  customer_id: string;
  delivery_region: string | null;
  delivery_city: string | null;
  delivery_line: string | null;
  delivery_postal_code: string | null;
  status: OrderStatus;
  currency: string;
  subtotal_minor: string;
  discount_minor: string;
  discount_percent: number | null;
  discount_kind: string | null;
  promo_code: string | null;
  total_minor: string;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancellation_reason: string | null;
}

interface OrderPaymentRow {
  order_id: string;
  payment_id: string;
  amount_minor: string;
  paid_at: Date;
}

interface OrderReturnRow {
  id: string;
  order_id: string;
  amount_minor: string;
  reason: string;
  returned_at: Date;
}

interface OrderReturnItemRow {
  return_id: string;
  product_id: string;
  quantity: number;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_minor: string;
  quantity: number;
}

const COLUMNS = `id, customer_id, status, currency, subtotal_minor, discount_minor, discount_percent, discount_kind,
  promo_code, total_minor, created_at, updated_at, paid_at, assembly_started_at, delivered_at, cancelled_at,
  cancellation_reason, delivery_region, delivery_city, delivery_line, delivery_postal_code`;

/**
 * Валюта хранится только в orders.orders: позиции заказа всегда в валюте заказа,
 * поэтому у order_items своей колонки валюты нет.
 */
export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: SqlExecutor) {}

  async findById(orderId: string): Promise<Order | null> {
    const rows = await this.db.query<OrderRow>(`SELECT ${COLUMNS} FROM orders.orders WHERE id = $1`, [orderId]);
    const [order] = await this.hydrate(rows);
    return order ?? null;
  }

  async lockById(orderId: string): Promise<Order | null> {
    const rows = await this.db.query<OrderRow>(`SELECT ${COLUMNS} FROM orders.orders WHERE id = $1 FOR UPDATE`, [
      orderId,
    ]);
    const [order] = await this.hydrate(rows);
    return order ?? null;
  }

  async list(filter: OrderFilter, page: Page): Promise<Order[]> {
    const rows = await this.db.query<OrderRow>(
      `SELECT ${COLUMNS} FROM orders.orders
        WHERE ($1::uuid IS NULL OR customer_id = $1::uuid)
          AND ($2::text IS NULL OR delivery_region = $2::text)
        ORDER BY created_at DESC, id DESC
        LIMIT $3 OFFSET $4`,
      [filter.customerId ?? null, filter.deliveryRegion ?? null, page.limit, page.offset],
    );
    return this.hydrate(rows);
  }

  async add(order: Order): Promise<void> {
    const s = order.toSnapshot();
    await this.db.query(
      `INSERT INTO orders.orders (${COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
      [
        s.id,
        s.customerId,
        s.status,
        s.currency,
        s.subtotalMinor,
        s.discountMinor,
        s.discountPercent,
        s.discountKind,
        s.promoCode,
        s.totalMinor,
        s.createdAt,
        s.updatedAt,
        s.paidAt,
        s.assemblyStartedAt,
        s.deliveredAt,
        s.cancelledAt,
        s.cancellationReason,
        s.deliveryAddress?.region ?? null,
        s.deliveryAddress?.city ?? null,
        s.deliveryAddress?.line ?? null,
        s.deliveryAddress?.postalCode ?? null,
      ],
    );
    await this.db.query(
      `INSERT INTO orders.order_items (order_id, product_id, product_name, unit_price_minor, quantity)
       SELECT $1::uuid, * FROM unnest($2::uuid[], $3::text[], $4::bigint[], $5::int[])`,
      [
        s.id,
        s.items.map((item) => item.productId),
        s.items.map((item) => item.productName),
        s.items.map((item) => item.unitPriceMinor),
        s.items.map((item) => item.quantity),
      ],
    );
    await this.savePayments(s.id, s.payments);
    await this.saveReturns(s.id, s.returns);
  }

  /**
   * Позиции и адрес доставки заказа неизменяемы, меняются только статус, отметки этапов и причина отмены;
   * засчитанные платежи только добавляются (ON CONFLICT — уже сохранённые не трогаем).
   */
  async update(order: Order): Promise<void> {
    const s = order.toSnapshot();
    await this.db.query(
      `UPDATE orders.orders
          SET status = $2, updated_at = $3, paid_at = $4, assembly_started_at = $5,
              delivered_at = $6, cancelled_at = $7, cancellation_reason = $8
        WHERE id = $1`,
      [s.id, s.status, s.updatedAt, s.paidAt, s.assemblyStartedAt, s.deliveredAt, s.cancelledAt, s.cancellationReason],
    );
    await this.savePayments(s.id, s.payments);
    await this.saveReturns(s.id, s.returns);
  }

  /** Возвраты позиций только добавляются: уже сохранённые не меняются (ON CONFLICT DO NOTHING). */
  private async saveReturns(orderId: string, returns: readonly OrderReturnData[]): Promise<void> {
    if (returns.length === 0) return;
    await this.db.query(
      `INSERT INTO orders.order_returns (id, order_id, amount_minor, reason, returned_at)
       SELECT r.id, $1::uuid, r.amount_minor, r.reason, r.returned_at
         FROM unnest($2::uuid[], $3::bigint[], $4::text[], $5::timestamptz[]) AS r(id, amount_minor, reason, returned_at)
       ON CONFLICT (id) DO NOTHING`,
      [
        orderId,
        returns.map((r) => r.returnId),
        returns.map((r) => r.amountMinor),
        returns.map((r) => r.reason),
        returns.map((r) => r.returnedAt),
      ],
    );
    const lines = returns.flatMap((r) => r.items.map((line) => ({ returnId: r.returnId, ...line })));
    await this.db.query(
      `INSERT INTO orders.order_return_items (return_id, product_id, quantity)
       SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::int[])
       ON CONFLICT (return_id, product_id) DO NOTHING`,
      [lines.map((l) => l.returnId), lines.map((l) => l.productId), lines.map((l) => l.quantity)],
    );
  }

  private async savePayments(orderId: string, payments: readonly OrderPaymentData[]): Promise<void> {
    if (payments.length === 0) return;
    await this.db.query(
      `INSERT INTO orders.order_payments (order_id, payment_id, amount_minor, paid_at)
       SELECT $1::uuid, * FROM unnest($2::uuid[], $3::bigint[], $4::timestamptz[])
       ON CONFLICT (payment_id) DO NOTHING`,
      [
        orderId,
        payments.map((p) => p.paymentId),
        payments.map((p) => p.amountMinor),
        payments.map((p) => p.paidAt),
      ],
    );
  }

  private async hydrate(rows: readonly OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];
    const currencyByOrder = new Map(rows.map((row) => [row.id, parseCurrency(row.currency, 'orders.orders.currency')]));
    const itemRows = await this.db.query<OrderItemRow>(
      `SELECT order_id, product_id, product_name, unit_price_minor, quantity
         FROM orders.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, product_name, product_id`,
      [rows.map((row) => row.id)],
    );
    const itemsByOrder = new Map<string, OrderItemData[]>();
    for (const row of itemRows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        productName: row.product_name,
        unitPriceMinor: toSafeInteger(row.unit_price_minor, 'orders.order_items.unit_price_minor'),
        currency: currencyByOrder.get(row.order_id)!,
        quantity: row.quantity,
      });
      itemsByOrder.set(row.order_id, list);
    }
    const paymentRows = await this.db.query<OrderPaymentRow>(
      `SELECT order_id, payment_id, amount_minor, paid_at
         FROM orders.order_payments WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, paid_at, payment_id`,
      [rows.map((row) => row.id)],
    );
    const paymentsByOrder = new Map<string, OrderPaymentData[]>();
    for (const row of paymentRows) {
      const list = paymentsByOrder.get(row.order_id) ?? [];
      list.push({
        paymentId: row.payment_id,
        amountMinor: toSafeInteger(row.amount_minor, 'orders.order_payments.amount_minor'),
        paidAt: row.paid_at,
      });
      paymentsByOrder.set(row.order_id, list);
    }
    const returnsByOrder = await this.loadReturns(rows.map((row) => row.id));
    return rows.map((row) =>
      Order.restore({
        id: row.id,
        customerId: row.customer_id,
        deliveryAddress: toDeliveryAddress(row),
        status: row.status,
        currency: currencyByOrder.get(row.id)!,
        items: itemsByOrder.get(row.id) ?? [],
        subtotalMinor: toSafeInteger(row.subtotal_minor, 'orders.orders.subtotal_minor'),
        discountMinor: toSafeInteger(row.discount_minor, 'orders.orders.discount_minor'),
        discountPercent: row.discount_percent,
        discountKind: toDiscountKind(row),
        promoCode: row.promo_code,
        totalMinor: toSafeInteger(row.total_minor, 'orders.orders.total_minor'),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        payments: paymentsByOrder.get(row.id) ?? [],
        paidAt: row.paid_at,
        assemblyStartedAt: row.assembly_started_at,
        deliveredAt: row.delivered_at,
        cancelledAt: row.cancelled_at,
        cancellationReason: row.cancellation_reason,
        returns: returnsByOrder.get(row.id) ?? [],
      }),
    );
  }

  private async loadReturns(orderIds: readonly string[]): Promise<Map<string, OrderReturnData[]>> {
    const returnRows = await this.db.query<OrderReturnRow>(
      `SELECT id, order_id, amount_minor, reason, returned_at
         FROM orders.order_returns WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, returned_at, id`,
      [orderIds],
    );
    const byOrder = new Map<string, OrderReturnData[]>();
    if (returnRows.length === 0) return byOrder;
    const itemRows = await this.db.query<OrderReturnItemRow>(
      `SELECT return_id, product_id, quantity
         FROM orders.order_return_items WHERE return_id = ANY($1::uuid[]) ORDER BY return_id, product_id`,
      [returnRows.map((row) => row.id)],
    );
    for (const row of returnRows) {
      const list = byOrder.get(row.order_id) ?? [];
      list.push({
        returnId: row.id,
        items: itemRows
          .filter((item) => item.return_id === row.id)
          .map((item) => ({ productId: item.product_id, quantity: item.quantity })),
        amountMinor: toSafeInteger(row.amount_minor, 'orders.order_returns.amount_minor'),
        reason: row.reason,
        returnedAt: row.returned_at,
      });
      byOrder.set(row.order_id, list);
    }
    return byOrder;
  }
}

/** Адрес хранится целиком или отсутствует (заказы, оформленные до появления адресов). */
function toDeliveryAddress(row: OrderRow): DeliveryAddressData | null {
  if (row.delivery_region === null) return null;
  if (row.delivery_city === null || row.delivery_line === null) {
    throw new Error(`Order ${row.id}: incomplete delivery address`);
  }
  return {
    region: row.delivery_region,
    city: row.delivery_city,
    line: row.delivery_line,
    postalCode: row.delivery_postal_code,
  };
}

function toDiscountKind(row: OrderRow): DiscountKind | null {
  if (row.discount_kind === null) return null;
  if (!isDiscountKind(row.discount_kind)) {
    throw new Error(`Order ${row.id}: unknown discount kind "${row.discount_kind}"`);
  }
  return row.discount_kind;
}
