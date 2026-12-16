import { Pool } from 'pg';
import { CartItem } from '../../domain/orders/cartItem';
import { CartRepository } from '../../domain/orders/cartRepository';

interface CartRow {
  id: string;
  user_id: string;
  product_id: string;
  quantity: number;
}

function toCartItem(row: CartRow): CartItem {
  return { id: row.id, userId: row.user_id, productId: row.product_id, quantity: row.quantity };
}

export class PostgresCartRepository implements CartRepository {
  constructor(private readonly pool: Pool) {}

  async findByUserId(userId: string): Promise<CartItem[]> {
    const { rows } = await this.pool.query<CartRow>(
      'SELECT id, user_id, product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY id ASC',
      [userId],
    );
    return rows.map(toCartItem);
  }

  /** Increments the quantity for the (userId, productId) line, creating it if necessary. */
  async addLine(userId: string, productId: string, quantity: number): Promise<CartItem> {
    const { rows } = await this.pool.query<CartRow>(
      `INSERT INTO cart_items (user_id, product_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id) DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity
       RETURNING id, user_id, product_id, quantity`,
      [userId, productId, quantity],
    );
    return toCartItem(rows[0]!);
  }

  async remove(userId: string, productId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [userId, productId]);
  }

  async clear(userId: string): Promise<void> {
    await this.pool.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }
}
