import type { Currency } from '../../shared/domain/money';
import { type Database, isUuid } from '../../shared/infrastructure/Database';
import { Product } from '../domain/Product';
import type { ProductRepository } from '../domain/ProductRepository';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_kopecks: string; // bigint приходит строкой
  currency: Currency;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

const toDomain = (r: ProductRow): Product =>
  Product.restore({
    id: r.id,
    name: r.name,
    description: r.description,
    priceKopecks: Number(r.price_kopecks),
    currency: r.currency,
    stock: r.stock,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  });

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Product | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIds(ids: readonly string[]): Promise<Product[]> {
    const valid = ids.filter(isUuid);
    if (valid.length === 0) return [];
    const rows = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id', [valid]);
    return rows.map(toDomain);
  }

  async findByIdsForUpdate(ids: readonly string[]): Promise<Product[]> {
    const valid = ids.filter(isUuid);
    if (valid.length === 0) return [];
    const rows = await this.db.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [valid],
    );
    return rows.map(toDomain);
  }

  async list(): Promise<Product[]> {
    const rows = await this.db.query<ProductRow>('SELECT * FROM products ORDER BY created_at, id');
    return rows.map(toDomain);
  }

  async save(p: Product): Promise<void> {
    await this.db.query(
      `INSERT INTO products (id, name, description, price_kopecks, currency, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         price_kopecks = EXCLUDED.price_kopecks,
         currency = EXCLUDED.currency,
         stock = EXCLUDED.stock,
         updated_at = EXCLUDED.updated_at`,
      [p.id, p.name, p.description, p.priceKopecks, p.currency, p.stock, p.createdAt, p.updatedAt],
    );
  }
}
