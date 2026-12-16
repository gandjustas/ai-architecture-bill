import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { CartRepository } from '../application/ports';
import { Cart } from '../domain/Cart';

interface CartItemRow {
  product_id: string;
  quantity: number;
}

export class PgCartRepository implements CartRepository {
  constructor(private readonly db: PgDatabase) {}

  async findByCustomerId(customerId: string): Promise<Cart> {
    const { rows } = await this.db.query<CartItemRow>(
      'SELECT product_id, quantity FROM cart_items WHERE customer_id = $1 ORDER BY product_id',
      [customerId],
    );
    return Cart.restore(
      customerId,
      rows.map((r) => ({ productId: r.product_id, quantity: r.quantity })),
    );
  }

  async save(cart: Cart): Promise<void> {
    await this.db.run(async () => {
      await this.db.query('DELETE FROM cart_items WHERE customer_id = $1', [cart.customerId]);
      for (const line of cart.lines) {
        await this.db.query('INSERT INTO cart_items (customer_id, product_id, quantity) VALUES ($1, $2, $3)', [
          cart.customerId,
          line.productId,
          line.quantity,
        ]);
      }
    });
  }
}
