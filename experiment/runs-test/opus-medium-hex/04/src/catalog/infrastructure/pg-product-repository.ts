import { Currency } from '../../shared/domain/money';
import { Database } from '../../shared/infrastructure/database';
import { Product } from '../domain/product';
import { ProductRepository } from '../domain/product-repository';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProductRow {
  id: string;
  name: string;
  price_kopecks: string;
  currency: Currency;
  stock: number;
}

const toDomain = (r: ProductRow) =>
  Product.restore({ id: r.id, name: r.name, priceKopecks: Number(r.price_kopecks), currency: r.currency, stock: r.stock });

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async list(): Promise<Product[]> {
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products ORDER BY created_at, id');
    return rows.map(toDomain);
  }

  async findById(id: string): Promise<Product | null> {
    if (!UUID_RE.test(id)) return null;
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    const valid = ids.filter((id) => UUID_RE.test(id));
    if (valid.length === 0) return [];
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = ANY($1::uuid[])', [valid]);
    return rows.map(toDomain);
  }

  async findByIdsForUpdate(ids: string[]): Promise<Product[]> {
    const valid = ids.filter((id) => UUID_RE.test(id));
    if (valid.length === 0) return [];
    // Consistent lock order prevents deadlocks between concurrent checkouts.
    const { rows } = await this.db.query<ProductRow>(
      'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
      [valid],
    );
    return rows.map(toDomain);
  }

  async save(product: Product): Promise<void> {
    await this.db.query(
      `INSERT INTO products (id, name, price_kopecks, currency, stock) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, price_kopecks = EXCLUDED.price_kopecks,
         currency = EXCLUDED.currency, stock = EXCLUDED.stock`,
      [product.id, product.name, product.priceKopecks, product.currency, product.stock],
    );
  }
}
