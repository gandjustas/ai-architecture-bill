import { Database } from '../../../shared/infrastructure/database';
import { CartLine } from '../domain/cart';
import { CartRepository } from '../domain/ports';

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: Database) {}

  async getLines(userId: string): Promise<CartLine[]> {
    const rows = await this.db.query<{ product_id: string; quantity: number }>(
      'SELECT product_id, quantity FROM cart_items WHERE user_id = $1::uuid ORDER BY product_id',
      [userId],
    );
    return rows.map((row) => ({ productId: row.product_id, quantity: row.quantity }));
  }

  async saveLines(userId: string, lines: readonly CartLine[]): Promise<void> {
    await this.db.withTransaction(async (client) => {
      await client.query('DELETE FROM cart_items WHERE user_id = $1::uuid', [userId]);
      for (const line of lines) {
        await client.query(
          'INSERT INTO cart_items (user_id, product_id, quantity) VALUES ($1::uuid, $2::uuid, $3)',
          [userId, line.productId, line.quantity],
        );
      }
    });
  }
}
