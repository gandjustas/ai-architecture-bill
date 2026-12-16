import { Currency } from '../../shared/domain/currency';
import { Money } from '../../shared/domain/money';
import { Database } from '../../shared/infrastructure/database';
import { FindOptions, ProductRepository } from '../application/ports';
import { Product } from '../domain/product';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_minor: string; // BIGINT приходит из pg строкой
  currency: Currency;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

function toDomain(row: ProductRow): Product {
  return Product.restore({
    id: row.id,
    name: row.name,
    description: row.description,
    price: Money.of(Number(row.price_minor), row.currency),
    stock: row.stock,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

const lock = (options?: FindOptions): string => (options?.forUpdate ? ' FOR UPDATE' : '');

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string, options?: FindOptions): Promise<Product | null> {
    const rows = await this.db.query<ProductRow>(`SELECT * FROM catalog.products WHERE id = $1${lock(options)}`, [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIds(ids: readonly string[], options?: FindOptions): Promise<Product[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query<ProductRow>(
      `SELECT * FROM catalog.products WHERE id = ANY($1::text[]) ORDER BY id${lock(options)}`,
      [ids],
    );
    return rows.map(toDomain);
  }

  async list(): Promise<Product[]> {
    const rows = await this.db.query<ProductRow>('SELECT * FROM catalog.products ORDER BY name, id');
    return rows.map(toDomain);
  }

  async save(product: Product): Promise<void> {
    await this.db.query(
      `INSERT INTO catalog.products (id, name, description, price_minor, currency, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         price_minor = EXCLUDED.price_minor,
         currency = EXCLUDED.currency,
         stock = EXCLUDED.stock,
         updated_at = EXCLUDED.updated_at`,
      [
        product.id,
        product.name,
        product.description,
        product.price.amountMinor,
        product.price.currency,
        product.stock,
        product.createdAt,
        product.updatedAt,
      ],
    );
  }
}
