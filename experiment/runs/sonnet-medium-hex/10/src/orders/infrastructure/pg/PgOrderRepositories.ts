import { Database } from '../../../shared/infrastructure/pg/Database';
import { CartRepository, OrderRepository } from '../../application/ports/ports';
import { Cart } from '../../domain/Cart';
import { Order } from '../../domain/Order';

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async get(userId: string): Promise<Cart> {
    const rows = await this.db.query(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id', [userId]);
    return Cart.restore(userId, rows.map(r => ({ productId: r.product_id, quantity: r.quantity })));
  }

  async save(cart: Cart): Promise<void> {
    await this.db.query('DELETE FROM cart_items WHERE user_id = $1', [cart.userId]);
    for (const i of cart.list()) {
      await this.db.query(
        'INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1,$2,$3)',
        [cart.userId, i.productId, i.quantity]);
    }
  }
}

export class PgOrderRepository implements OrderRepository {
  constructor(private readonly db: Database) {}

  async insert(o: Order) {
    await this.db.query(
      `INSERT INTO orders (id, user_id, status, total_kopecks, currency, discount_kopecks, promo_code, created_at, updated_at,
                          delivery_region, delivery_address)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
      [o.id, o.userId, o.status, o.totalKopecks, o.currency, o.discountKopecks, o.promoCode, o.createdAt, o.updatedAt,
       o.deliveryRegion, JSON.stringify(o.deliveryAddress)]);
    for (const l of o.lines) {
      await this.db.query(
        `INSERT INTO order_items (order_id, product_id, name, unit_kopecks, quantity)
         VALUES ($1,$2,$3,$4,$5)`,
        [o.id, l.productId, l.name, l.unitPriceKopecks, l.quantity]);
    }
  }

  async update(o: Order) {
    await this.db.query(
      `UPDATE orders SET status=$2, updated_at=$3, assembly_started=$4, cancellation_reason=$5, refunded_kopecks=$6
       WHERE id=$1`,
      [o.id, o.status, o.updatedAt, o.assemblyStarted, o.cancellationReason, o.refundedKopecks]);
    for (const l of o.lines) {
      await this.db.query(
        'UPDATE order_items SET returned_quantity=$3 WHERE order_id=$1 AND product_id=$2',
        [o.id, l.productId, l.returnedQuantity]);
    }
  }

  async findById(id: string) { return this.loadOne('SELECT * FROM orders WHERE id = $1', id); }
  async findByIdForUpdate(id: string) { return this.loadOne('SELECT * FROM orders WHERE id = $1 FOR UPDATE', id); }
  async findByUser(userId: string) {
    return this.hydrate(await this.db.query('SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC', [userId]));
  }
  async findForStaff(userId: string, region: string) {
    return this.hydrate(await this.db.query(
      'SELECT * FROM orders WHERE delivery_region = $1 OR user_id = $2 ORDER BY created_at DESC', [region, userId]));
  }

  private async loadOne(sql: string, id: string): Promise<Order | null> {
    return (await this.hydrate(await this.db.query(sql, [id])))[0] ?? null;
  }

  private async hydrate(orderRows: any[]): Promise<Order[]> {
    if (!orderRows.length) return [];
    const items = await this.db.query(
      'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[])', [orderRows.map(r => r.id)]);
    return orderRows.map(r => Order.restore({
      id: r.id, userId: r.user_id, status: r.status, assemblyStarted: r.assembly_started,
      discountKopecks: Number(r.discount_kopecks), promoCode: r.promo_code,
      deliveryAddress: r.delivery_address ?? { region: r.delivery_region, city: '', street: '', house: '' },
      cancellationReason: r.cancellation_reason, refundedKopecks: Number(r.refunded_kopecks), createdAt: r.created_at, updatedAt: r.updated_at,
      lines: items.filter(i => i.order_id === r.id).map(i => ({
        productId: i.product_id, name: i.name, unitPriceKopecks: Number(i.unit_kopecks), currency: r.currency, quantity: i.quantity,
        returnedQuantity: i.returned_quantity,
      })),
    }));
  }
}
