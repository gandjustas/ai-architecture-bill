import { Pool } from 'pg';
import { InsufficientStockError, NotFoundError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/money';
import { Product, StockItem } from '../domain/product';
import { ProductRepository } from '../application/ports/product-repository';

type ProductRow = {
  id: string;
  name: string;
  price_kopecks: string;
  currency: string;
  stock: number;
};

function toDomain(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    priceKopecks: Number(row.price_kopecks),
    currency: row.currency as Currency,
    stock: row.stock,
  };
}

export class PgProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async list(): Promise<Product[]> {
    const { rows } = await this.pool.query<ProductRow>('SELECT * FROM products ORDER BY name');
    return rows.map(toDomain);
  }

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.pool.query<ProductRow>('SELECT * FROM products WHERE id = $1', [
      id,
    ]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    const { rows } = await this.pool.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[])',
      [ids]
    );
    return rows.map(toDomain);
  }

  async add(product: Product): Promise<void> {
    await this.pool.query(
      'INSERT INTO products (id, name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4, $5)',
      [product.id, product.name, product.priceKopecks, product.currency, product.stock]
    );
  }

  async addStock(productId: string, quantity: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      'UPDATE products SET stock = stock + $2 WHERE id = $1',
      [productId, quantity]
    );
    return (rowCount ?? 0) > 0;
  }

  async reserveStock(items: StockItem[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        const { rows } = await client.query<{ name: string }>(
          'SELECT name FROM products WHERE id = $1 FOR UPDATE',
          [item.productId]
        );
        const product = rows[0];
        if (!product) {
          throw new NotFoundError(`Product ${item.productId} not found`);
        }
        const { rowCount } = await client.query(
          'UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2',
          [item.productId, item.quantity]
        );
        if ((rowCount ?? 0) === 0) {
          throw new InsufficientStockError(`Not enough stock for "${product.name}"`);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async releaseStock(items: StockItem[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of items) {
        await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [
          item.productId,
          item.quantity,
        ]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
