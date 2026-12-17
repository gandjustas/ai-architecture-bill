import { Pool } from 'pg';
import { Cart, CartItem } from '../../../domain/orders/cart';
import { CartRepository } from '../../../domain/orders/ports';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

export class PgCartRepository implements CartRepository {
  constructor(private readonly pool: Pool) {}

  async get(userId: string): Promise<Cart> {
    const result = await this.pool.query<CartItemRow>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id',
      [userId],
    );
    const items: CartItem[] = result.rows.map((row) => ({
      productId: row.product_id,
      quantity: row.quantity,
    }));
    return { userId, items };
  }

  async addItem(userId: string, item: CartItem): Promise<void> {
    await this.pool.query(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
         DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [userId, item.productId, item.quantity],
    );
  }

  async removeItem(userId: string, productId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
      userId,
      productId,
    ]);
  }

  async clear(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }
}