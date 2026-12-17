import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { Order, OrderItem, OrderStatus } from '../../../domain/orders/order';
import { OrderRepository } from '../../../domain/orders/ports';
import { Currency } from '../../../domain/shared/currency';

interface OrderRow {
  id: string;
  user_id: string;
  status: OrderStatus;
  total_cents: number;
  currency: Currency;
  assembly_started: boolean;
  subtotal_cents: number;
  discount_cents: number;
  promo_code: string | null;
  delivery_region: string;
  created_at: Date;
}

interface OrderItemRow {
  id: string;
  order_id: string;
  product_id: string;
  name: string;
  price_cents: number;
  quantity: number;
}

function mapOrder(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    subtotalCents: row.subtotal_cents,
    discountCents: row.discount_cents,
    promoCode: row.promo_code,
    totalCents: row.total_cents,
    currency: row.currency,
    deliveryRegion: row.delivery_region,
    assemblyStarted: row.assembly_started,
    createdAt: row.created_at,
    items,
  };
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly pool: Pool) {}

  async save(order: Order): Promise<void> {
    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO orders (id, user_id, status, total_cents, currency, assembly_started, subtotal_cents, discount_cents, promo_code, delivery_region, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          order.id,
          order.userId,
          order.status,
          order.totalCents,
          order.currency,
          order.assemblyStarted,
          order.subtotalCents,
          order.discountCents,
          order.promoCode,
          order.deliveryRegion,
          order.createdAt,
        ],
      );
      for (const item of order.items) {
        await client.query(
          `INSERT INTO order_items (id, order_id, product_id, name, price_cents, quantity)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [randomUUID(), order.id, item.productId, item.name, item.priceCents, item.quantity],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async findById(id: string): Promise<Order | null> {
    const order = await this.loadOrder(id);
    return order;
  }

  async findByUser(userId: string): Promise<Order[]> {
    return this.loadOrders('WHERE user_id = $1', [userId]);
  }

  async findByRegion(region: string): Promise<Order[]> {
    return this.loadOrders('WHERE delivery_region = $1', [region]);
  }

  async findAll(): Promise<Order[]> {
    return this.loadOrders('', []);
  }

  async setStatus(id: string, status: OrderStatus): Promise<void> {
    await this.pool.query('UPDATE orders SET status = $2 WHERE id = $1', [id, status]);
  }

  async setAssemblyStarted(id: string, started: boolean): Promise<void> {
    await this.pool.query('UPDATE orders SET assembly_started = $2 WHERE id = $1', [id, started]);
  }

  private async loadOrder(id: string): Promise<Order | null> {
    const orders = await this.loadOrders('WHERE id = $1', [id]);
    return orders[0] ?? null;
  }

  private async loadOrders(whereClause: string, params: unknown[]): Promise<Order[]> {
    const ordersResult = await this.pool.query<OrderRow>(
      `SELECT * FROM orders ${whereClause} ORDER BY created_at, id`,
      params,
    );
    if (ordersResult.rows.length === 0) {
      return [];
    }
    const ids = ordersResult.rows.map((row) => row.id);
    const itemsResult = await this.pool.query<OrderItemRow>(
      'SELECT * FROM order_items WHERE order_id = ANY($1) ORDER BY id',
      [ids],
    );
    const itemsByOrder = new Map<string, OrderItem[]>();
    for (const row of itemsResult.rows) {
      const list = itemsByOrder.get(row.order_id) ?? [];
      list.push({
        productId: row.product_id,
        name: row.name,
        priceCents: row.price_cents,
        quantity: row.quantity,
      });
      itemsByOrder.set(row.order_id, list);
    }
    return ordersResult.rows.map((row) => mapOrder(row, itemsByOrder.get(row.id) ?? []));
  }
}