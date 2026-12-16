import { Pool } from 'pg';
import { Product } from '../../domain/catalog/product';
import { ProductRepository } from '../../domain/catalog/productRepository';
import { InsufficientStockError, NotFoundError } from '../../domain/shared/errors';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_kopecks: string | number;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: Number(row.price_kopecks),
    stock: row.stock,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.pool.query<ProductRow>(
      'SELECT id, name, description, price_kopecks, stock, created_at, updated_at FROM products WHERE id = $1',
      [id],
    );
    return rows[0] ? toProduct(rows[0]) : null;
  }

  async findAll(): Promise<Product[]> {
    const { rows } = await this.pool.query<ProductRow>(
      'SELECT id, name, description, price_kopecks, stock, created_at, updated_at FROM products ORDER BY created_at ASC',
    );
    return rows.map(toProduct);
  }

  async save(product: Product): Promise<Product> {
    const { rows } = await this.pool.query<ProductRow>(
      `INSERT INTO products (id, name, description, price_kopecks, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         price_kopecks = EXCLUDED.price_kopecks,
         stock = EXCLUDED.stock,
         updated_at = EXCLUDED.updated_at
       RETURNING id, name, description, price_kopecks, stock, created_at, updated_at`,
      [product.id, product.name, product.description, product.priceKopecks, product.stock, product.createdAt, product.updatedAt],
    );
    return toProduct(rows[0]!);
  }

  /**
   * Atomic decrement: the UPDATE is conditional on stock >= delta so two
   * concurrent checkouts cannot overdraw the same product.
   */
  async decrementStock(id: string, delta: number): Promise<Product> {
    const { rows } = await this.pool.query<ProductRow>(
      `UPDATE products
       SET stock = stock - $2, updated_at = now()
       WHERE id = $1 AND stock >= $2
       RETURNING id, name, description, price_kopecks, stock, created_at, updated_at`,
      [id, delta],
    );
    if (!rows[0]) {
      const current = await this.findById(id);
      if (!current) throw new NotFoundError('Product', id);
      throw new InsufficientStockError(id, delta, current.stock);
    }
    return toProduct(rows[0]);
  }

  async incrementStock(id: string, delta: number): Promise<Product> {
    const { rows } = await this.pool.query<ProductRow>(
      `UPDATE products
       SET stock = stock + $2, updated_at = now()
       WHERE id = $1
       RETURNING id, name, description, price_kopecks, stock, created_at, updated_at`,
      [id, delta],
    );
    if (!rows[0]) throw new NotFoundError('Product', id);
    return toProduct(rows[0]);
  }
}
