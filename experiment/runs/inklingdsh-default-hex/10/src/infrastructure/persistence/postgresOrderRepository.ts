import { Pool } from 'pg';
import { Order, OrderItem, OrderStatus } from '../../domain/orders/order';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { Currency } from '../../domain/shared/currency';

interface OrderRow {
  id: string;
  user_id: string;
  status: OrderStatus;
  subtotal_kopecks: string | number;
  discount_kopecks: string | number;
  promo_code: string | null;
  total_kopecks: string | number;
  currency: Currency;
  delivery_region: string | null;
  delivery_street: string | null;
  assembly_started_at: Date | null;
  cancellation_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  unit_price_kopecks: string | number;
  quantity: number;
  currency: Currency;
}

const ORDER_COLUMNS = 'id, user_id, status, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency, delivery_region, delivery_street, assembly_started_at, cancellation_reason, created_at, updated_at';

function toOrder(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    subtotalKopecks: Number(row.subtotal_kopecks),
    discountKopecks: Number(row.discount_kopecks),
    promoCode: row.promo_code,
    totalKopecks: Number(row.total_kopecks),
    currency: row.currency,
    deliveryRegion: row.delivery_region,
    deliveryStreet: row.delivery_street,
    items,
    assemblyStartedAt: row.assembly_started_at,
    cancellationReason: row.cancellation_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  private async loadItems(orderId: string): Promise<OrderItem[]> {
    const { rows } = await this.pool.query<OrderItemRow>(
      'SELECT id, order_id, product_id, product_name, unit_price_kopecks, quantity, currency FROM order_items WHERE order_id = $1 ORDER BY id ASC',
      [orderId],
    );
    return rows.map((r) => ({
      id: r.id,
      orderId: r.order_id,
      productId: r.product_id,
      productName: r.product_name,
      unitPriceKopecks: Number(r.unit_price_kopecks),
      quantity: r.quantity,
      currency: r.currency,
    }));
  }

  async findById(id: string): Promise<Order | null> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders WHERE id = $1`,
      [id],
    );
    const row = rows[0];
    if (!row) return null;
    return toOrder(row, await this.loadItems(id));
  }

  async findByUserId(userId: string): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    const orders: Order[] = [];
    for (const row of rows) {
      orders.push(toOrder(row, await this.loadItems(row.id)));
    }
    return orders;
  }

  async findAll(): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM orders ORDER BY created_at DESC`,
    );
    const orders: Order[] = [];
    for (const row of rows) {
      orders.push(toOrder(row, await this.loadItems(row.id)));
    }
    return orders;
  }

  /** Inserts a new order, or updates the status/total of an existing one. */
  async save(order: Order): Promise<Order> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO orders (id, user_id, status, subtotal_kopecks, discount_kopecks, promo_code, total_kopecks, currency, delivery_region, delivery_street, assembly_started_at, cancellation_reason, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           subtotal_kopecks = EXCLUDED.subtotal_kopecks,
           discount_kopecks = EXCLUDED.discount_kopecks,
           promo_code = EXCLUDED.promo_code,
           total_kopecks = EXCLUDED.total_kopecks,
           currency = EXCLUDED.currency,
           delivery_region = EXCLUDED.delivery_region,
           delivery_street = EXCLUDED.delivery_street,
           assembly_started_at = EXCLUDED.assembly_started_at,
           cancellation_reason = EXCLUDED.cancellation_reason,
           updated_at = EXCLUDED.updated_at`,
        [order.id, order.userId, order.status, order.subtotalKopecks, order.discountKopecks, order.promoCode, order.totalKopecks, order.currency, order.deliveryRegion, order.deliveryStreet, order.assemblyStartedAt, order.cancellationReason, order.createdAt, order.updatedAt],
      );

      // Replace items only for a newly created order (idempotency on save).
      const { rows: existing } = await client.query('SELECT id FROM order_items WHERE order_id = $1 LIMIT 1', [order.id]);
      if (existing.length === 0) {
        for (const item of order.items) {
          await client.query(
            `INSERT INTO order_items (id, order_id, product_id, product_name, unit_price_kopecks, quantity, currency)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [item.id, order.id, item.productId, item.productName, item.unitPriceKopecks, item.quantity, item.currency],
          );
        }
      }
      await client.query('COMMIT');
      const saved = await this.findById(order.id);
      return saved ?? order;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
