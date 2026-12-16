import type { Database } from '../../shared/infrastructure/Database';
import { Cart } from '../domain/Cart';
import type { CartRepository } from '../domain/repositories';

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async get(customerId: string): Promise<Cart> {
    const rows = await this.db.query<{ product_id: string; quantity: number }>(
      'SELECT product_id, quantity FROM cart_items WHERE customer_id = $1 ORDER BY added_at, product_id',
      [customerId],
    );
    return Cart.restore(customerId, rows.map((r) => ({ productId: r.product_id, quantity: r.quantity })));
  }

  async save(cart: Cart): Promise<void> {
    const items = cart.items;
    await this.db.transaction(async () => {
      const productIds = items.map((i) => i.productId);
      await this.db.query('DELETE FROM cart_items WHERE customer_id = $1 AND NOT (product_id = ANY($2::text[]))', [
        cart.customerId,
        productIds,
      ]);
      for (const item of items) {
        await this.db.query(
          `INSERT INTO cart_items (customer_id, product_id, quantity) VALUES ($1, $2, $3)
           ON CONFLICT (customer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
          [cart.customerId, item.productId, item.quantity],
        );
      }
    });
  }
}
