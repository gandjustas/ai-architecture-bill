import { ConflictError } from '../../../shared/errors';
import { Currency } from '../../../shared/currency';
import { Database } from '../../../infrastructure/db';
import { Product } from '../domain/product';
import { ProductRepository, StockItem } from '../application/ports';

interface ProductRow {
  id: string;
  name: string;
  price_kopecks: string;
  currency: Currency;
  stock: number;
  created_at: Date;
}

function toProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    priceKopecks: Number(row.price_kopecks),
    currency: row.currency,
    stock: row.stock,
    createdAt: row.created_at,
  };
}

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async list(): Promise<Product[]> {
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products ORDER BY created_at, id');
    return rows.map(toProduct);
  }

  async findByIds(ids: string[]): Promise<Product[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.db.query<ProductRow>('SELECT * FROM products WHERE id = ANY($1)', [ids]);
    return rows.map(toProduct);
  }

  async create(product: Product): Promise<void> {
    await this.db.query(
      'INSERT INTO products (id, name, price_kopecks, currency, stock, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [product.id, product.name, product.priceKopecks, product.currency, product.stock, product.createdAt],
    );
  }

  async reserveStock(items: StockItem[]): Promise<void> {
    for (const item of items) {
      const { rowCount } = await this.db.query(
        'UPDATE products SET stock = stock - $2 WHERE id = $1 AND stock >= $2',
        [item.productId, item.quantity],
      );
      if (rowCount !== 1) {
        throw new ConflictError(`insufficient stock for product ${item.productId}`);
      }
    }
  }

  async releaseStock(items: StockItem[]): Promise<void> {
    for (const item of items) {
      await this.db.query('UPDATE products SET stock = stock + $2 WHERE id = $1', [
        item.productId,
        item.quantity,
      ]);
    }
  }
}
