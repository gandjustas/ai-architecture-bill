import { PgDatabase, isUuid } from '../../infrastructure/db/pg-database';
import { CartRepository } from '../application/ports';
import { Cart } from '../domain/cart';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: PgDatabase) {}

  async findByUserId(userId: string): Promise<Cart> {
    const { rows } = await this.db.query<CartItemRow>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY position',
      [userId],
    );
    return Cart.restore(
      userId,
      rows.map((row) => ({ productId: row.product_id, quantity: row.quantity })),
    );
  }

  async loadForUpdate(userId: string): Promise<Cart> {
    // A cart may have no rows yet, so a per-user advisory lock (released at commit/rollback)
    // serializes concurrent changes instead of a row lock.
    await this.db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`cart:${userId}`]);
    return this.findByUserId(userId);
  }

  async save(cart: Cart): Promise<void> {
    await this.db.query('DELETE FROM cart_items WHERE user_id = $1', [cart.userId]);
    const items = cart.items.filter((item) => isUuid(item.productId));
    if (items.length === 0) {
      return;
    }
    await this.db.query(
      `INSERT INTO cart_items (user_id, product_id, quantity, position)
       SELECT $1, t.product_id, t.quantity, t.position - 1
         FROM unnest($2::uuid[], $3::int[]) WITH ORDINALITY AS t(product_id, quantity, position)`,
      [cart.userId, items.map((i) => i.productId), items.map((i) => i.quantity)],
    );
  }
}
