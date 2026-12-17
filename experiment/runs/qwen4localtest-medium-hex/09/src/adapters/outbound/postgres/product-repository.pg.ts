import { Pool } from 'pg';
import { Product } from '../../../domain/catalog/product';
import { ProductRepository } from '../../../domain/catalog/ports';
import { Currency } from '../../../domain/shared/currency';

interface ProductRow {
  id: string;
  name: string;
  price_cents: number;
  currency: Currency;
  stock: number;
  created_at: Date;
}

function mapRow(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    priceCents: row.price_cents,
    currency: row.currency,
    stock: row.stock,
    createdAt: row.created_at,
  };
}

export class PgProductRepository implements ProductRepository {
  constructor(private readonly pool: Pool) {}

  async save(product: Product): Promise<void> {
    await this.pool.query(
      `INSERT INTO products (id, name, price_cents, currency, stock, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name,
             price_cents = EXCLUDED.price_cents,
             currency = EXCLUDED.currency,
             stock = EXCLUDED.stock`,
      [product.id, product.name, product.priceCents, product.currency, product.stock, product.createdAt],
    );
  }

  async findById(id: string): Promise<Product | null> {
    const result = await this.pool.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async findAll(): Promise<Product[]> {
    const result = await this.pool.query<ProductRow>('SELECT * FROM products ORDER BY created_at, id');
    return result.rows.map(mapRow);
  }
}