import { Database } from '../../shared/infrastructure/database';
import { CartRepository, LockOptions } from '../application/ports';
import { Cart } from '../domain/cart';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async get(customerId: string, options?: LockOptions): Promise<Cart> {
    const rows = await this.db.query<CartItemRow>(
      `SELECT product_id, quantity FROM orders.cart_items
       WHERE customer_id = $1 ORDER BY product_id${options?.forUpdate ? ' FOR UPDATE' : ''}`,
      [customerId],
    );
    return Cart.restore(customerId, rows.map((r) => ({ productId: r.product_id, quantity: r.quantity })));
  }

  async save(cart: Cart): Promise<void> {
    const lines = cart.lines;
    await this.db.transaction(async () => {
      await this.db.query(
        'DELETE FROM orders.cart_items WHERE customer_id = $1 AND NOT (product_id = ANY($2::text[]))',
        [cart.customerId, lines.map((l) => l.productId)],
      );
      for (const line of lines) {
        await this.db.query(
          `INSERT INTO orders.cart_items (customer_id, product_id, quantity) VALUES ($1, $2, $3)
           ON CONFLICT (customer_id, product_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
          [cart.customerId, line.productId, line.quantity],
        );
      }
    });
  }
}
