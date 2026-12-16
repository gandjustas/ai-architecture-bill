import type { Pool, PoolClient } from 'pg';
import type { ProductRepository } from './application';
import type { Product, NewProduct } from './api';

export class PgProducts implements ProductRepository {
  constructor(private db: Pool | PoolClient) {}
  async list() {
    return (await this.db.query<Product>('SELECT * FROM products ORDER BY name,id')).rows;
  }
  async insert(p: NewProduct) {
    return (await this.db.query<Product>(
      'INSERT INTO products(name,price,stock) VALUES ($1,$2,$3) RETURNING *',
      [p.name,p.price,p.stock])).rows[0];
  }
  async lock(id: string) {
    return (await this.db.query<Product>('SELECT * FROM products WHERE id=$1 FOR UPDATE', [id])).rows[0];
  }
  async adjust(id: string, delta: number) {
    await this.db.query('UPDATE products SET stock=stock+$2 WHERE id=$1', [id,delta]);
  }
}
