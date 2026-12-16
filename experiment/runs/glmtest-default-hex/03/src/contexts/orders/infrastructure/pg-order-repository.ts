import { Database } from '../../../shared/infrastructure/database';
import { Currency } from '../../../shared/money';
import { Order, OrderItem, OrderStatus } from '../domain/order';
import { OrderRepository } from '../domain/ports';

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  currency: string;
  total_minor: string | number;
  created_at: Date;
}

interface OrderItemRow {
  product_id: string;
  title: string;
  unit_price_minor: string | number;
  quantity: number;
}

interface OrderWithItemsRow extends OrderRow, Partial<OrderItemRow> {}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  async save(order: Order): Promise<void> {
    await this.db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO orders (id, user_id, status, currency, total_minor, created_at)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
        [order.id, order.userId, order.status, order.currency, order.totalMinorUnits, order.createdAt],
      );
      for (const item of order.items) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, title, unit_price_minor, quantity)
           VALUES ($1::uuid, $2::uuid, $3, $4, $5)`,
          [order.id, item.productId, item.title, item.unitPriceMinorUnits, item.quantity],
        );
      }
    });
  }

  async findById(id: string): Promise<Order | null> {
    const orderRows = await this.db.query<OrderRow>(
      'SELECT id, user_id, status, currency, total_minor, created_at FROM orders WHERE id = $1::uuid',
      [id],
    );
    if (!orderRows[0]) {
      return null;
    }
    const itemRows = await this.db.query<OrderItemRow>(
      `SELECT product_id, title, unit_price_minor, quantity
       FROM order_items WHERE order_id = $1::uuid ORDER BY product_id`,
      [id],
    );
    return hydrate(
      orderRows[0],
      itemRows.map((item) => ({
        productId: item.product_id,
        title: item.title,
        unitPriceMinorUnits: Number(item.unit_price_minor),
        quantity: item.quantity,
      })),
    );
  }

  async listByUser(userId: string): Promise<Order[]> {
    return this.listByQuery(
      'SELECT o.id, o.user_id, o.status, o.currency, o.total_minor, o.created_at, i.product_id, i.title, i.unit_price_minor, i.quantity FROM orders o LEFT JOIN order_items i ON i.order_id = o.id WHERE o.user_id = $1::uuid ORDER BY o.created_at DESC, o.id, i.product_id',
      [userId],
    );
  }

  async listAll(): Promise<Order[]> {
    return this.listByQuery(
      'SELECT o.id, o.user_id, o.status, o.currency, o.total_minor, o.created_at, i.product_id, i.title, i.unit_price_minor, i.quantity FROM orders o LEFT JOIN order_items i ON i.order_id = o.id ORDER BY o.created_at DESC, o.id, i.product_id',
    );
  }

  async updateStatus(id: string, status: OrderStatus): Promise<void> {
    await this.db.execute('UPDATE orders SET status = $2 WHERE id = $1::uuid', [id, status]);
  }

  private async listByQuery(text: string, params: readonly unknown[] = []): Promise<Order[]> {
    const rows = await this.db.query<OrderWithItemsRow>(text, params as unknown[]);
    const orders: Order[] = [];
    let current: { row: OrderRow; items: Omit<OrderItem, 'currency'>[] } | null = null;
    for (const row of rows) {
      if (!current || current.row.id !== row.id) {
        if (current) {
          orders.push(hydrate(current.row, current.items));
        }
        current = { row, items: [] };
      }
      if (current && row.product_id) {
        current.items.push({
          productId: row.product_id,
          title: row.title ?? '',
          unitPriceMinorUnits: Number(row.unit_price_minor ?? 0),
          quantity: row.quantity ?? 0,
        });
      }
    }
    if (current) {
      orders.push(hydrate(current.row, current.items));
    }
    return orders;
  }
}

function hydrate(row: OrderRow, items: Omit<OrderItem, 'currency'>[]): Order {
  return Order.fromPersistence(
    row.id,
    row.user_id,
    row.currency,
    row.status,
    items.map((item) => ({ ...item, currency: row.currency as Currency })),
    new Date(row.created_at),
  );
}
