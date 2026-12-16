import { Database } from '../../../infrastructure/db';
import { CartItem } from '../domain/cart';
import { CartRepository } from '../application/ports';

interface CartRow {
  product_id: string;
  quantity: number;
}

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async getItems(userId: string): Promise<CartItem[]> {
    const { rows } = await this.db.query<CartRow>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY product_id',
      [userId],
    );
    return rows.map((row) => ({ productId: row.product_id, quantity: row.quantity }));
  }

  async add(userId: string, productId: string, quantity: number): Promise<void> {
    await this.db.query(
      `INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, product_id)
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`,
      [userId, productId, quantity],
    );
  }

  async setQuantity(userId: string, productId: string, quantity: number): Promise<void> {
    await this.db.query(
      'UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND product_id = $2',
      [userId, productId, quantity],
    );
  }

  async remove(userId: string, productId: string): Promise<void> {
    await this.db.query('DELETE FROM cart_items WHERE user_id = $1 AND product_id = $2', [
      userId,
      productId,
    ]);
  }

  async clear(userId: string): Promise<void> {
    await this.db.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
  }
}
