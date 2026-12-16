import type { Database } from '../../../infrastructure/postgres.js';
import type { Currency } from '../../../shared/money.js';
import type {
  CartRepository, OrderPaymentReader, OrderReader, OrderRepository, OrderScope, RecordedOrderPayment,
} from '../application/ports.js';
import type { CartItem, Order, OrderItem, OrderStatus, PaymentMethod, PromoCode } from '../domain/order.js';

export class PostgresCarts implements CartRepository {
  constructor(private readonly database: Database) {}

  async lock(buyerId: string): Promise<void> {
    await this.database.query('INSERT INTO carts (buyer_id) VALUES ($1) ON CONFLICT DO NOTHING', [buyerId]);
    await this.database.query('SELECT buyer_id FROM carts WHERE buyer_id = $1 FOR UPDATE', [buyerId]);
  }

  async getItems(buyerId: string): Promise<CartItem[]> {
    const result = await this.database.query<CartItem>(
      'SELECT product_id AS "productId", quantity FROM cart_items WHERE buyer_id = $1 ORDER BY product_id',
      [buyerId],
    );
    return result.rows;
  }

  async setItem(buyerId: string, item: CartItem): Promise<void> {
    await this.database.query(
      `INSERT INTO cart_items (buyer_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (buyer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [buyerId, item.productId, item.quantity],
    );
  }

  async removeItem(buyerId: string, productId: string): Promise<void> {
    await this.database.query('DELETE FROM cart_items WHERE buyer_id = $1 AND product_id = $2', [buyerId, productId]);
  }

  async clear(buyerId: string): Promise<void> {
    await this.database.query('DELETE FROM cart_items WHERE buyer_id = $1', [buyerId]);
  }
}

interface OrderRow {
  id: string;
  buyer_id: string;
  status: OrderStatus;
  assembly_started: boolean;
  subtotal_minor: string;
  discount_minor: string;
  total_minor: string;
  promo_code: PromoCode | null;
  currency: Currency;
  created_at: Date;
  payment_method: PaymentMethod | null;
  payment_reference: string | null;
  refund_reference: string | null;
  cancellation_reason: string | null;
  items: OrderItem[];
}

interface PaymentRow extends Omit<RecordedOrderPayment, 'amountMinor'> {
  amountMinor: string;
}

const ORDER_QUERY = `
  SELECT o.id, o.buyer_id, o.status, o.assembly_started,
         o.subtotal_minor, o.discount_minor, o.total_minor, o.promo_code, o.currency, o.created_at,
         o.payment_method, o.payment_reference, o.refund_reference, o.cancellation_reason,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'productId', i.product_id, 'name', i.name,
             'unitPriceMinor', i.unit_price_minor, 'currency', o.currency, 'quantity', i.quantity
           ) ORDER BY i.product_id)
           FROM order_items i WHERE i.order_id = o.id
         ), '[]'::jsonb) AS items
  FROM orders o`;

function toOrder(row: OrderRow): Order {
  return {
    id: row.id,
    buyerId: row.buyer_id,
    status: row.status,
    assemblyStarted: row.assembly_started,
    items: row.items,
    subtotalMinor: Number(row.subtotal_minor),
    discountMinor: Number(row.discount_minor),
    totalMinor: Number(row.total_minor),
    promoCode: row.promo_code,
    currency: row.currency,
    createdAt: row.created_at,
    paymentMethod: row.payment_method,
    paymentReference: row.payment_reference,
    refundReference: row.refund_reference,
    cancellationReason: row.cancellation_reason,
  };
}

export class PostgresOrders implements OrderReader, OrderRepository, OrderPaymentReader {
  constructor(private readonly database: Database) {}

  async list(scope: OrderScope): Promise<Order[]> {
    const buyer = 'buyerId' in scope;
    const where = buyer ? 'WHERE o.buyer_id = $1' : '';
    const result = await this.database.query<OrderRow>(
      `${ORDER_QUERY} ${where} ORDER BY o.created_at DESC, o.id DESC`,
      buyer ? [scope.buyerId] : [],
    );
    return result.rows.map(toOrder);
  }

  async listPayments(): Promise<RecordedOrderPayment[]> {
    const result = await this.database.query<PaymentRow>(
      `SELECT id AS "orderId", total_minor AS "amountMinor", currency, payment_method AS method,
              payment_reference AS "paymentReference", refund_reference AS "refundReference",
              CASE WHEN refund_reference IS NOT NULL THEN cancellation_reason END AS "refundReason",
              CASE WHEN refund_reference IS NULL THEN 'paid' ELSE 'refunded' END AS status
       FROM orders
       WHERE payment_reference IS NOT NULL
       ORDER BY created_at DESC, id DESC`,
    );
    return result.rows.map(row => ({ ...row, amountMinor: Number(row.amountMinor) }));
  }

  find(id: string, scope: OrderScope): Promise<Order | undefined> {
    return this.read(id, scope, false);
  }

  lock(id: string, scope: OrderScope): Promise<Order | undefined> {
    return this.read(id, scope, true);
  }

  private async read(id: string, scope: OrderScope, lock: boolean): Promise<Order | undefined> {
    const buyer = 'buyerId' in scope;
    const where = buyer ? 'AND o.buyer_id = $2' : '';
    const locking = lock ? 'FOR UPDATE OF o' : '';
    const result = await this.database.query<OrderRow>(
      `${ORDER_QUERY} WHERE o.id = $1 ${where} ${locking}`,
      buyer ? [id, scope.buyerId] : [id],
    );
    return result.rows[0] && toOrder(result.rows[0]);
  }

  async create(order: Order): Promise<void> {
    await this.database.query(
      `INSERT INTO orders (
         id, buyer_id, status, total_minor, currency, created_at, payment_method, payment_reference,
         refund_reference, assembly_started, cancellation_reason, subtotal_minor, discount_minor, promo_code
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        order.id, order.buyerId, order.status, order.totalMinor, order.currency,
        order.createdAt, order.paymentMethod, order.paymentReference, order.refundReference,
        order.assemblyStarted, order.cancellationReason,
        order.subtotalMinor, order.discountMinor, order.promoCode,
      ],
    );
    for (const item of order.items) {
      await this.database.query(
        `INSERT INTO order_items (order_id, product_id, name, unit_price_minor, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [order.id, item.productId, item.name, item.unitPriceMinor, item.quantity],
      );
    }
  }

  async saveStatus(order: Order): Promise<void> {
    await this.database.query(
      `UPDATE orders SET
         status = $2, payment_method = $3, payment_reference = $4, refund_reference = $5,
         assembly_started = $6, cancellation_reason = $7
       WHERE id = $1`,
      [
        order.id, order.status, order.paymentMethod, order.paymentReference, order.refundReference,
        order.assemblyStarted, order.cancellationReason,
      ],
    );
  }
}
