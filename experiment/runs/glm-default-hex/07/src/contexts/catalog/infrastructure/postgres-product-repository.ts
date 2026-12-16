import { Pool } from 'pg';
import { Currency } from '../../../shared/domain/money';
import { Product } from '../../domain/product';
import {
  ProductRepository,
  ProductReservation,
} from '../../domain/product-repository';

interface ProductRow {
  id: string;
  title: string;
  description: string;
  price_minor: string | number;
  currency: string;
  stock: number;
  created_at: Date;
}

/** Adapter: PostgreSQL implementation of the ProductRepository port. */
export class PostgresProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async findById(id: string): Promise<Product | null> {
    const result = await this.pool.query<ProductRow>(
      'SELECT id, title, description, price_minor, currency, stock, created_at FROM catalog.products WHERE id = $1',
      [id],
    );
    return result.rows.length > 0 ? mapRow(result.rows[0]) : null;
  }

  async findByIds(ids: readonly string[]): Promise<Product[]> {
    if (ids.length === 0) {
      return [];
    }
    const result = await this.pool.query<ProductRow>(
      'SELECT id, title, description, price_minor, currency, stock, created_at FROM catalog.products WHERE id = ANY($1::uuid[])',
      [...ids],
    );
    return result.rows.map(mapRow);
  }

  async list(params: { limit: number; offset: number }): Promise<Product[]> {
    const result = await this.pool.query<ProductRow>(
      'SELECT id, title, description, price_minor, currency, stock, created_at FROM catalog.products ORDER BY created_at DESC, id LIMIT $1 OFFSET $2',
      [params.limit, params.offset],
    );
    return result.rows.map(mapRow);
  }

  async save(product: Product): Promise<void> {
    await this.pool.query(
      `INSERT INTO catalog.products (id, title, description, price_minor, currency, stock, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         price_minor = EXCLUDED.price_minor,
         currency = EXCLUDED.currency,
         stock = EXCLUDED.stock`,
      [
        product.id,
        product.title,
        product.description,
        product.priceMinor,
        product.currency,
        product.stock,
        product.createdAt,
      ],
    );
  }

  async reserveStock(items: readonly ProductReservation[]): Promise<boolean> {
    if (items.length === 0) {
      return true;
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      let reserved = 0;
      for (const item of items) {
        // Conditional update: decrements only when enough stock is left.
        const result = await client.query(
          'UPDATE catalog.products SET stock = stock - $2 WHERE id = $1 AND stock >= $2',
          [item.productId, item.quantity],
        );
        reserved += result.rowCount ?? 0;
      }
      if (reserved !== items.length) {
        await client.query('ROLLBACK');
        return false;
      }
      await client.query('COMMIT');
      return true;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async releaseStock(items: readonly ProductReservation[]): Promise<void> {
    for (const item of items) {
      await this.pool.query('UPDATE catalog.products SET stock = stock + $2 WHERE id = $1', [
        item.productId,
        item.quantity,
      ]);
    }
  }
}

function mapRow(row: ProductRow): Product {
  return Product.rehydrate({
    id: row.id,
    title: row.title,
    description: row.description,
    priceMinor: Number(row.price_minor),
    currency: row.currency as Currency,
    stock: Number(row.stock),
    createdAt: new Date(row.created_at),
  });
}
