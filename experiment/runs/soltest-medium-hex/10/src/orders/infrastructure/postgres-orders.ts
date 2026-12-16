import type { Queryable } from '../../infrastructure/database';
import type { CartItem, Order, OrderItem } from '../domain';
import type { OrderScope, OrdersRepository } from '../ports';
import type { OrderReturn } from '../returns';

type AmountField = 'subtotalMinorUnits' | 'discountMinorUnits' | 'totalMinorUnits' | 'paidMinorUnits' | 'returnedMinorUnits';
type OrderRow = Omit<Order, 'items' | AmountField> & {
  subtotalMinorUnits: string;
  discountMinorUnits: string;
  totalMinorUnits: string;
  paidMinorUnits: string;
  returnedMinorUnits: string;
};
type ItemRow = OrderItem & { orderId: string };

const orderFields = `id, customer_id AS "customerId", status, currency,
  subtotal_minor_units AS "subtotalMinorUnits", discount_minor_units AS "discountMinorUnits",
  total_minor_units AS "totalMinorUnits", paid_minor_units AS "paidMinorUnits",
  returned_minor_units AS "returnedMinorUnits", promo_code AS "promoCode",
  created_at AS "createdAt", assembly_started AS "assemblyStarted",
  CASE WHEN delivery_region IS NOT NULL
    THEN json_build_object('region', delivery_region, 'addressLine', delivery_address_line)
  END AS "deliveryAddress"`;

function scopeColumn(scope: OrderScope): ['customer_id' | 'delivery_region', string] {
  return 'customerId' in scope ? ['customer_id', scope.customerId] : ['delivery_region', scope.region];
}

export class PostgresOrders implements OrdersRepository {
  constructor(private readonly db: Queryable) {}

  async lockCart(customerId: string): Promise<void> {
    await this.db.query('INSERT INTO carts (customer_id) VALUES ($1) ON CONFLICT DO NOTHING', [customerId]);
    await this.db.query('SELECT customer_id FROM carts WHERE customer_id = $1 FOR UPDATE', [customerId]);
  }

  async listCart(customerId: string): Promise<CartItem[]> {
    const result = await this.db.query<CartItem>(
      'SELECT product_id AS "productId", quantity FROM cart_items WHERE customer_id = $1 ORDER BY product_id',
      [customerId],
    );
    return result.rows;
  }

  async setCartItem(customerId: string, productId: string, quantity: number): Promise<void> {
    if (quantity === 0) {
      await this.db.query('DELETE FROM cart_items WHERE customer_id = $1 AND product_id = $2', [customerId, productId]);
      return;
    }

    await this.db.query(
      `INSERT INTO cart_items (customer_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (customer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [customerId, productId, quantity],
    );
  }

  async clearCart(customerId: string): Promise<void> {
    await this.db.query('DELETE FROM cart_items WHERE customer_id = $1', [customerId]);
  }

  async insert(order: Order): Promise<void> {
    await this.db.query(
      `INSERT INTO orders (
         id, customer_id, status, subtotal_minor_units, discount_minor_units, total_minor_units, promo_code,
         currency, created_at, assembly_started, paid_minor_units, delivery_region, delivery_address_line
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        order.id, order.customerId, order.status, order.subtotalMinorUnits, order.discountMinorUnits,
        order.totalMinorUnits, order.promoCode, order.currency, order.createdAt, order.assemblyStarted, order.paidMinorUnits,
        order.deliveryAddress?.region ?? null, order.deliveryAddress?.addressLine ?? null,
      ],
    );
    for (const item of order.items) {
      await this.db.query(
        'INSERT INTO order_items (order_id, product_id, name, unit_price_minor_units, quantity) VALUES ($1, $2, $3, $4, $5)',
        [order.id, item.productId, item.name, item.unitPriceMinorUnits, item.quantity],
      );
    }
  }

  async list(scope: OrderScope): Promise<Order[]> {
    const [column, value] = scopeColumn(scope);
    const result = await this.db.query<OrderRow>(
      `SELECT ${orderFields} FROM orders WHERE ${column} = $1 ORDER BY created_at DESC, id`, [value],
    );
    return this.withItems(result.rows);
  }

  async listIdsByRegion(region: string): Promise<string[]> {
    const result = await this.db.query<{ id: string }>('SELECT id FROM orders WHERE delivery_region = $1', [region]);
    return result.rows.map(row => row.id);
  }

  async find(id: string, scope: OrderScope, lock: boolean): Promise<Order | null> {
    const [column, value] = scopeColumn(scope);
    const result = await this.db.query<OrderRow>(
      `SELECT ${orderFields} FROM orders WHERE id = $1 AND ${column} = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, value],
    );
    const [order] = await this.withItems(result.rows);
    return order ?? null;
  }

  async updateStatus({ id, status, paidMinorUnits, returnedMinorUnits }: Pick<
    Order, 'id' | 'status' | 'paidMinorUnits' | 'returnedMinorUnits'
  >): Promise<void> {
    await this.db.query('UPDATE orders SET status = $2, paid_minor_units = $3, returned_minor_units = $4 WHERE id = $1', [
      id, status, paidMinorUnits, returnedMinorUnits,
    ]);
  }

  async insertReturn(refund: OrderReturn): Promise<void> {
    await this.db.query(
      `INSERT INTO order_returns (id, order_id, amount_minor_units, items, reason, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [refund.id, refund.orderId, refund.amountMinorUnits, JSON.stringify(refund.items), refund.reason, refund.createdAt],
    );
    for (const { productId, quantity } of refund.items) {
      await this.db.query(
        'UPDATE order_items SET returned_quantity = returned_quantity + $3 WHERE order_id = $1 AND product_id = $2',
        [refund.orderId, productId, quantity],
      );
    }
  }

  async markAssemblyStarted(id: string): Promise<void> {
    await this.db.query('UPDATE orders SET assembly_started = true WHERE id = $1', [id]);
  }

  private async withItems(rows: OrderRow[]): Promise<Order[]> {
    if (rows.length === 0) return [];

    const result = await this.db.query<ItemRow>(
      `SELECT order_id AS "orderId", product_id AS "productId", quantity, name,
              unit_price_minor_units AS "unitPriceMinorUnits", returned_quantity AS "returnedQuantity"
       FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY product_id`,
      [rows.map(row => row.id)],
    );
    const itemsByOrder = new Map<string, OrderItem[]>();
    for (const { orderId, ...item } of result.rows) {
      const items = itemsByOrder.get(orderId);
      if (items) items.push(item);
      else itemsByOrder.set(orderId, [item]);
    }

    return rows.map(row => ({
      ...row,
      subtotalMinorUnits: Number(row.subtotalMinorUnits),
      discountMinorUnits: Number(row.discountMinorUnits),
      totalMinorUnits: Number(row.totalMinorUnits),
      paidMinorUnits: Number(row.paidMinorUnits),
      returnedMinorUnits: Number(row.returnedMinorUnits),
      items: itemsByOrder.get(row.id) ?? [],
    }));
  }
}
