import { PgDatabase } from '../../shared/infrastructure/pg/PgDatabase';
import { Currency } from '../../shared/kernel/money';
import { ProductRepository } from '../application/ports';
import { Product } from '../domain/Product';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_kopecks: string; // BIGINT приходит из pg строкой
  currency: Currency;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(product: Product): Promise<void> {
    await this.db.query(
      `INSERT INTO products (id, name, description, price_kopecks, currency, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name, description = EXCLUDED.description,
             price_kopecks = EXCLUDED.price_kopecks, stock = EXCLUDED.stock, updated_at = EXCLUDED.updated_at`,
      [
        product.id,
        product.name,
        product.description,
        product.priceKopecks,
        product.currency,
        product.stock,
        product.createdAt,
        product.updatedAt,
      ],
    );
  }

  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? toProduct(rows[0]) : null;
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = ANY($1::uuid[])', [ids]);
    return rows.map(toProduct);
  }

  async findByIdsForUpdate(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    // Единый порядок блокировок (ORDER BY id) исключает взаимные блокировки между параллельными заказами
    const { rows } = await this.db.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [ids],
    );
    return rows.map(toProduct);
  }

  async list(): Promise<Product[]> {
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products ORDER BY created_at, id');
    return rows.map(toProduct);
  }
}

function toProduct(row: ProductRow): Product {
  return Product.restore({
    id: row.id,
    name: row.name,
    description: row.description,
    priceKopecks: Number(row.price_kopecks),
    currency: row.currency,
    stock: row.stock,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
