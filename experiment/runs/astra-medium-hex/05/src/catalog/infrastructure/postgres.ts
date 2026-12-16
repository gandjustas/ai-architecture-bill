import { Pool, PoolClient } from 'pg';
import { ProductRepository } from '../application';
import { Product, Quantity } from '../contracts';

const columns = 'id, name, price_kopecks AS "priceKopecks", currency, stock';
export class PgProducts implements ProductRepository {
  constructor(private db: Pool | PoolClient) {}
  async list() {
    return (await this.db.query<Product>('SELECT ' + columns + ' FROM products ORDER BY name,id')).rows;
  }
  async find(id: string) {
    return (await this.db.query<Product>('SELECT ' + columns + ' FROM products WHERE id=$1', [id])).rows[0] ?? null;
  }
  async take(item: Quantity) {
    const result = await this.db.query<Product>(
      'UPDATE products SET stock=stock-$2 WHERE id=$1 AND stock >= $2 RETURNING ' + columns,
      [item.productId, item.quantity]);
    return result.rows[0] ?? null;
  }
  async putBack(item: Quantity) {
    await this.db.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [item.productId, item.quantity]);
  }
}
