import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { toSafeInteger } from '../../platform/db/pgUtils';
import { parseCurrency } from '../../shared/domain/Currency';
import type { Page } from '../../shared/domain/Page';
import { Product } from '../domain/Product';
import type { ProductRepository } from '../domain/ProductRepository';

interface ProductRow {
  id: string;
  name: string;
  description: string;
  price_minor: string;
  currency: string;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = 'id, name, description, price_minor, currency, stock, created_at, updated_at';

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: SqlExecutor) {}

  async findById(id: string): Promise<Product | null> {
    const rows = await this.db.query<ProductRow>(`SELECT ${COLUMNS} FROM catalog.products WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIds(ids: readonly string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query<ProductRow>(
      `SELECT ${COLUMNS} FROM catalog.products WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [ids],
    );
    return rows.map(toDomain);
  }

  async lockByIds(ids: readonly string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const rows = await this.db.query<ProductRow>(
      `SELECT ${COLUMNS} FROM catalog.products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [ids],
    );
    return rows.map(toDomain);
  }

  async list(page: Page): Promise<Product[]> {
    const rows = await this.db.query<ProductRow>(
      `SELECT ${COLUMNS} FROM catalog.products ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [page.limit, page.offset],
    );
    return rows.map(toDomain);
  }

  async add(product: Product): Promise<void> {
    const s = product.toSnapshot();
    await this.db.query(
      `INSERT INTO catalog.products (id, name, description, price_minor, currency, stock, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [s.id, s.name, s.description, s.priceMinor, s.currency, s.stock, s.createdAt, s.updatedAt],
    );
  }

  async update(product: Product): Promise<void> {
    const s = product.toSnapshot();
    await this.db.query(
      `UPDATE catalog.products
          SET name = $2, description = $3, price_minor = $4, currency = $5, stock = $6, updated_at = $7
        WHERE id = $1`,
      [s.id, s.name, s.description, s.priceMinor, s.currency, s.stock, s.updatedAt],
    );
  }
}

function toDomain(row: ProductRow): Product {
  return Product.restore({
    id: row.id,
    name: row.name,
    description: row.description,
    priceMinor: toSafeInteger(row.price_minor, 'catalog.products.price_minor'),
    currency: parseCurrency(row.currency, 'catalog.products.currency'),
    stock: row.stock,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}
