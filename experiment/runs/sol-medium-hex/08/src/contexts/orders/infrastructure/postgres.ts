import type { Database } from '../../../infrastructure/postgres.js';
import type { Currency } from '../../../shared/money.js';
import type {
  CartRepository, OrderPaymentReader, OrderReader, OrderRepository, OrderScope, RecordedOrderPayment,
} from '../application/ports.js';
import type { CartItem, Order, OrderItem, OrderPaymentRecord, OrderStatus, PromoCode } from '../domain/order.js';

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
  cancellation_reason: string | null;
  items: OrderItem[];
  payments: OrderPaymentRecord[];
}

interface PaymentRow extends Omit<RecordedOrderPayment, 'amountMinor'> {
  amountMinor: string;
}

const ORDER_QUERY = `
  SELECT o.id, o.buyer_id, o.status, o.assembly_started,
         o.subtotal_minor, o.discount_minor, o.total_minor, o.promo_code, o.currency, o.created_at,
         o.cancellation_reason,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'productId', i.product_id, 'name', i.name,
             'unitPriceMinor', i.unit_price_minor, 'currency', o.currency, 'quantity', i.quantity
           ) ORDER BY i.product_id)
           FROM order_items i WHERE i.order_id = o.id
         ), '[]'::jsonb) AS items,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'id', p.id, 'amountMinor', p.amount_minor, 'method', p.method,
             'paymentReference', p.payment_reference, 'refundReference', p.refund_reference
           ) ORDER BY p.id)
           FROM order_payments p WHERE p.order_id = o.id
         ), '[]'::jsonb) AS payments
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
    payments: row.payments,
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
      `SELECT p.id AS "paymentId", o.id AS "orderId", p.amount_minor AS "amountMinor", o.currency, p.method,
              p.payment_reference AS "paymentReference", p.refund_reference AS "refundReference",
              CASE WHEN p.refund_reference IS NOT NULL THEN o.cancellation_reason END AS "refundReason",
              CASE WHEN p.refund_reference IS NULL THEN 'paid' ELSE 'refunded' END AS status
       FROM order_payments p JOIN orders o ON o.id = p.order_id
       ORDER BY o.created_at DESC, o.id DESC, p.id`,
    );
    return result.rows.map(row => ({ ...row, amountMinor: Number(row.amountMinor) }));
  }

  async find(id: string, scope: OrderScope): Promise<Order | undefined> {
    const buyer = 'buyerId' in scope;
    const where = buyer ? 'AND o.buyer_id = $2' : '';
    const result = await this.database.query<OrderRow>(
      `${ORDER_QUERY} WHERE o.id = $1 ${where}`,
      buyer ? [id, scope.buyerId] : [id],
    );
    return result.rows[0] && toOrder(result.rows[0]);
  }

  async lock(id: string, scope: OrderScope): Promise<Order | undefined> {
    const buyer = 'buyerId' in scope;
    const where = buyer ? 'AND buyer_id = $2' : '';
    const result = await this.database.query(
      `SELECT id FROM orders WHERE id = $1 ${where} FOR UPDATE`,
      buyer ? [id, scope.buyerId] : [id],
    );
    if (result.rowCount === 0) {
      return undefined;
    }

    // Read payments in a fresh snapshot after any competing transaction releases the lock.
    return this.find(id, scope);
  }

  async create(order: Order): Promise<void> {
    await this.database.query(
      `INSERT INTO orders (
         id, buyer_id, status, total_minor, currency, created_at,
         assembly_started, cancellation_reason, subtotal_minor, discount_minor, promo_code
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        order.id, order.buyerId, order.status, order.totalMinor, order.currency,
        order.createdAt,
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
      'UPDATE orders SET status = $2, assembly_started = $3, cancellation_reason = $4 WHERE id = $1',
      [order.id, order.status, order.assemblyStarted, order.cancellationReason],
    );
  }

  async addPayment(orderId: string, payment: OrderPaymentRecord): Promise<void> {
    await this.database.query(
      `INSERT INTO order_payments (order_id, id, amount_minor, method, payment_reference)
       VALUES ($1, $2, $3, $4, $5)`,
      [orderId, payment.id, payment.amountMinor, payment.method, payment.paymentReference],
    );
  }

  async saveRefund(orderId: string, paymentId: string, refundReference: string): Promise<void> {
    await this.database.query(
      'UPDATE order_payments SET refund_reference = $3 WHERE order_id = $1 AND id = $2',
      [orderId, paymentId, refundReference],
    );
  }
}
