import type { Queryable } from '../../infrastructure/database';
import type { Product } from '../domain';
import type { CatalogRepository } from '../ports';

const fields = 'id, name, price_minor_units AS "priceMinorUnits", currency, stock';

export class PostgresCatalog implements CatalogRepository {
  constructor(private readonly db: Queryable) {}

  async insert(product: Product): Promise<void> {
    await this.db.query(
      'INSERT INTO products (id, name, price_minor_units, currency, stock) VALUES ($1, $2, $3, $4, $5)',
      [product.id, product.name, product.priceMinorUnits, product.currency, product.stock],
    );
  }

  async list(): Promise<Product[]> {
    const result = await this.db.query<Product>(`SELECT ${fields} FROM products ORDER BY name, id`);
    return result.rows;
  }

  async find(id: string): Promise<Product | null> {
    const result = await this.db.query<Product>(`SELECT ${fields} FROM products WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async findMany(ids: string[]): Promise<Product[]> {
    const result = await this.db.query<Product>(`SELECT ${fields} FROM products WHERE id = ANY($1::uuid[])`, [ids]);
    return result.rows;
  }

  async takeStock(id: string, quantity: number): Promise<Product | null> {
    const result = await this.db.query<Product>(
      `UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING ${fields}`,
      [id, quantity],
    );
    return result.rows[0] ?? null;
  }

  async returnStock(id: string, quantity: number): Promise<void> {
    const result = await this.db.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [id, quantity]);
    if (result.rowCount !== 1) throw new Error(`Product ${id} is missing during stock return`);
  }
}
