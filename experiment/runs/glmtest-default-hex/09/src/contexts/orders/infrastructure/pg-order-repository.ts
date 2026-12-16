import { Database } from '../../../shared/infrastructure/database';
import { Currency } from '../../../shared/money';
import { Region } from '../../../shared/regions';
import { Order, OrderItem, OrderStatus } from '../domain/order';
import { OrderRepository } from '../domain/ports';

interface OrderRow {
  id: string;
  user_id: string;
  status: string;
  currency: string;
  delivery_region: string;
  delivery_address: string;
  total_minor: string | number;
  subtotal_minor: string | number;
  discount_minor: string | number;
  discount_percent: string | number;
  discount_source: string | null;
  created_at: Date;
  assembly_started: boolean;
  cancellation_reason: string | null;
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
        `INSERT INTO orders (id, user_id, status, currency, delivery_region, delivery_address,
                             total_minor, created_at, assembly_started, cancellation_reason,
                             subtotal_minor, discount_minor, discount_percent, discount_source)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          order.id,
          order.userId,
          order.status,
          order.currency,
          order.deliveryRegion,
          order.deliveryAddress,
          order.totalMinorUnits,
          order.createdAt,
          order.assemblyStarted,
          order.cancellationReason,
          order.subtotalMinorUnits,
          order.discountMinorUnits,
          order.discountPercent,
          order.discountSource,
        ],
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
      `SELECT id, user_id, status, currency, delivery_region, delivery_address,
              total_minor, created_at, assembly_started, cancellation_reason,
              subtotal_minor, discount_minor, discount_percent, discount_source
       FROM orders WHERE id = $1::uuid`,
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
      `SELECT o.id, o.user_id, o.status, o.currency, o.delivery_region, o.delivery_address,
              o.total_minor, o.created_at, o.assembly_started, o.cancellation_reason,
              o.subtotal_minor, o.discount_minor, o.discount_percent, o.discount_source,
              i.product_id, i.title, i.unit_price_minor, i.quantity
       FROM orders o LEFT JOIN order_items i ON i.order_id = o.id
       WHERE o.user_id = $1::uuid ORDER BY o.created_at DESC, o.id, i.product_id`,
      [userId],
    );
  }

  async listByRegion(region: Region): Promise<Order[]> {
    return this.listByQuery(
      `SELECT o.id, o.user_id, o.status, o.currency, o.delivery_region, o.delivery_address,
              o.total_minor, o.created_at, o.assembly_started, o.cancellation_reason,
              o.subtotal_minor, o.discount_minor, o.discount_percent, o.discount_source,
              i.product_id, i.title, i.unit_price_minor, i.quantity
       FROM orders o LEFT JOIN order_items i ON i.order_id = o.id
       WHERE o.delivery_region = $1 ORDER BY o.created_at DESC, o.id, i.product_id`,
      [region],
    );
  }

  async updateStatus(
    id: string,
    status: OrderStatus,
    cancellationReason: string | null,
  ): Promise<void> {
    await this.db.execute(
      'UPDATE orders SET status = $2, cancellation_reason = $3 WHERE id = $1::uuid',
      [id, status, cancellationReason],
    );
  }

  async updateAssemblyStarted(id: string, assemblyStarted: boolean): Promise<void> {
    await this.db.execute('UPDATE orders SET assembly_started = $2 WHERE id = $1::uuid', [
      id,
      assemblyStarted,
    ]);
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
  return Order.fromPersistence({
    id: row.id,
    userId: row.user_id,
    currency: row.currency,
    deliveryRegion: row.delivery_region,
    deliveryAddress: row.delivery_address,
    status: row.status,
    items: items.map((item) => ({ ...item, currency: row.currency as Currency })),
    createdAt: new Date(row.created_at),
    assemblyStarted: row.assembly_started,
    cancellationReason: row.cancellation_reason,
    subtotalMinorUnits: Number(row.subtotal_minor),
    discountPercent: Number(row.discount_percent),
    discountSource: row.discount_source,
    discountMinorUnits: Number(row.discount_minor),
  });
}
