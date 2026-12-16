import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { toSafeInteger } from '../../platform/db/pgUtils';
import type { Page } from '../../shared/domain/Page';
import { Order, type OrderItemData, type OrderStatus } from '../domain/Order';
import type { OrderFilter, OrderRepository } from '../domain/repositories';

interface OrderRow {
  id: string;
  customer_id: string;
  status: OrderStatus;
  total_kopecks: string;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
}

interface OrderItemRow {
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: string;
  quantity: number;
}

const COLUMNS = 'id, customer_id, status, total_kopecks, created_at, updated_at, paid_at, delivered_at, cancelled_at';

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
        ORDER BY created_at DESC, id DESC
        LIMIT $2 OFFSET $3`,
      [filter.customerId ?? null, page.limit, page.offset],
    );
    return this.hydrate(rows);
  }

  async add(order: Order): Promise<void> {
    const s = order.toSnapshot();
    await this.db.query(
      `INSERT INTO orders.orders (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [s.id, s.customerId, s.status, s.totalKopecks, s.createdAt, s.updatedAt, s.paidAt, s.deliveredAt, s.cancelledAt],
    );
    await this.db.query(
      `INSERT INTO orders.order_items (order_id, product_id, product_name, unit_price_kopecks, quantity)
       SELECT $1::uuid, * FROM unnest($2::uuid[], $3::text[], $4::bigint[], $5::int[])`,
      [
        s.id,
        s.items.map((item) => item.productId),
        s.items.map((item) => item.productName),
        s.items.map((item) => item.unitPriceKopecks),
        s.items.map((item) => item.quantity),
      ],
    );
  }

  /** Позиции заказа неизменяемы, меняются только статус и отметки времени. */
  async update(order: Order): Promise<void> {
    const s = order.toSnapshot();
    await this.db.query(
      `UPDATE orders.orders
          SET status = $2, updated_at = $3, paid_at = $4, delivered_at = $5, cancelled_at = $6
        WHERE id = $1`,
      [s.id, s.status, s.updatedAt, s.paidAt, s.deliveredAt, s.cancelledAt],
    );
  }

  private async hydrate(rows: readonly OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];
    const itemRows = await this.db.query<OrderItemRow>(
      `SELECT order_id, product_id, product_name, unit_price_kopecks, quantity
         FROM orders.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, product_name, product_id`,
      [rows.map((row) => row.id)],
    );
    const itemsByOrder = new Map<string, OrderItemData[]>();
    for (const row of itemRows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        productName: row.product_name,
        unitPriceKopecks: toSafeInteger(row.unit_price_kopecks, 'orders.order_items.unit_price_kopecks'),
        quantity: row.quantity,
      });
      itemsByOrder.set(row.order_id, list);
    }
    return rows.map((row) =>
      Order.restore({
        id: row.id,
        customerId: row.customer_id,
        status: row.status,
        items: itemsByOrder.get(row.id) ?? [],
        totalKopecks: toSafeInteger(row.total_kopecks, 'orders.orders.total_kopecks'),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        paidAt: row.paid_at,
        deliveredAt: row.delivered_at,
        cancelledAt: row.cancelled_at,
      }),
    );
  }
}
