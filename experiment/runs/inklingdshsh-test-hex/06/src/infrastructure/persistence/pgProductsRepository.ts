import type { Pool } from 'pg';
import type {
  ProductsRepository,
  StockService,
} from '../../contexts/catalog/ports/productRepository.js';
import type { Product } from '../../contexts/catalog/domain/product.js';
import type { Currency } from '../../shared/currency.js';
import type { TransactionHandle } from '../../shared/transaction.js';

interface ProductRow {
  id: string;
  name: string;
  price_kopecks: string | number; // BIGINT comes back as string
  stock: number;
  currency: string;
  created_at: Date;
  updated_at: Date;
}

function rowToProduct(row: ProductRow): Product {
  return {
    id: row.id,
    name: row.name,
    priceKopecks: Number(row.price_kopecks),
    stock: row.stock,
    currency: row.currency as Currency,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PgProductsRepository implements ProductsRepository, StockService {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  async findAll(exec?: TransactionHandle): Promise<Product[]> {
    const res = await this.exec(exec).query<ProductRow>('SELECT * FROM products ORDER BY created_at ASC');
    return res.rows.map(rowToProduct);
  }

  async findById(id: string, exec?: TransactionHandle): Promise<Product | null> {
    const res = await this.exec(exec).query<ProductRow>('SELECT * FROM products WHERE id = $1', [id]);
    const row = res.rows[0];
    return row ? rowToProduct(row) : null;
  }

  async create(
    data: { name: string; priceKopecks: number; stock: number; currency: Currency },
    exec?: TransactionHandle,
  ): Promise<Product> {
    const res = await this.exec(exec).query<ProductRow>(
      'INSERT INTO products (name, price_kopecks, stock, currency) VALUES ($1, $2, $3, $4) RETURNING *',
      [data.name, data.priceKopecks, data.stock, data.currency],
    );
    const row = res.rows[0];
    if (!row) throw new Error('failed to create product');
    return rowToProduct(row);
  }

  async update(
    id: string,
    patch: Partial<Pick<Product, 'name' | 'priceKopecks' | 'stock' | 'currency'>>,
    exec?: TransactionHandle,
  ): Promise<Product> {
    const sets: string[] = [];
    const params: unknown[] = [];
    let i = 1;
    if (patch.name !== undefined) {
      sets.push(`name = $${i++}`);
      params.push(patch.name);
    }
    if (patch.priceKopecks !== undefined) {
      sets.push(`price_kopecks = $${i++}`);
      params.push(patch.priceKopecks);
    }
    if (patch.stock !== undefined) {
      sets.push(`stock = $${i++}`);
      params.push(patch.stock);
    }
    if (patch.currency !== undefined) {
      sets.push(`currency = $${i++}`);
      params.push(patch.currency);
    }
    if (sets.length === 0) {
      const existing = await this.findById(id, exec);
      if (!existing) throw new Error('product not found');
      return existing;
    }
    sets.push('updated_at = now()');
    params.push(id);
    const res = await this.exec(exec).query<ProductRow>(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $${i} RETURNING *`,
      params,
    );
    const row = res.rows[0];
    if (!row) throw new Error('product not found');
    return rowToProduct(row);
  }

  // --- StockService (catalog's public interface for orders) ---

  async getStock(productId: string, exec?: TransactionHandle): Promise<number | null> {
    const res = await this.exec(exec).query<{ stock: number }>(
      'SELECT stock FROM products WHERE id = $1',
      [productId],
    );
    return res.rows[0] ? res.rows[0].stock : null;
  }

  async decrementStock(productId: string, quantity: number, exec?: TransactionHandle): Promise<boolean> {
    const res = await this.exec(exec).query<{ stock: number }>(
      'UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1 AND stock >= $2 RETURNING stock',
      [productId, quantity],
    );
    return res.rows.length > 0;
  }

  async incrementStock(productId: string, quantity: number, exec?: TransactionHandle): Promise<void> {
    await this.exec(exec).query(
      'UPDATE products SET stock = stock + $2, updated_at = now() WHERE id = $1',
      [productId, quantity],
    );
  }
}
