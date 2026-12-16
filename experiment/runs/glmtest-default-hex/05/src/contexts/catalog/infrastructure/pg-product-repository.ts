import { Database } from '../../../shared/infrastructure/database';
import { Currency } from '../../../shared/money';
import { Product, ProductDraft, ProductPatch } from '../domain/product';
import { ProductRepository, StockLine } from '../domain/ports';

interface ProductRow {
  id: string;
  title: string;
  price_minor: string | number;
  currency: string;
  stock: number;
}

/** Sentinel used to roll back a partial stock reservation inside a transaction. */
class StockReservationFailed extends Error {}

function mapRow(row: ProductRow): Product {
  return {
    id: row.id,
    title: row.title,
    priceMinorUnits: Number(row.price_minor),
    currency: row.currency as Currency,
    stock: row.stock,
  };
}

const PRODUCT_COLUMNS = 'id, title, price_minor, currency, stock';

export class PgProductRepository implements ProductRepository {
  constructor(private readonly db: Database) {}

  async create(draft: ProductDraft): Promise<Product> {
    const rows = await this.db.query<ProductRow>(
      `INSERT INTO products (title, price_minor, currency, stock)
       VALUES ($1, $2, $3, $4)
       RETURNING ${PRODUCT_COLUMNS}`,
      [draft.title, draft.priceMinorUnits, draft.currency, draft.stock],
    );
    return mapRow(rows[0]);
  }

  async findById(id: string): Promise<Product | null> {
    const rows = await this.db.query<ProductRow>(
      `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = $1::uuid`,
      [id],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async list(): Promise<Product[]> {
    const rows = await this.db.query<ProductRow>(
      `SELECT ${PRODUCT_COLUMNS} FROM products ORDER BY created_at, id`,
    );
    return rows.map(mapRow);
  }

  async update(id: string, patch: ProductPatch): Promise<Product | null> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.title !== undefined) {
      params.push(patch.title);
      sets.push(`title = $${params.length}`);
    }
    if (patch.priceMinorUnits !== undefined) {
      params.push(patch.priceMinorUnits);
      sets.push(`price_minor = $${params.length}`);
    }
    if (patch.currency !== undefined) {
      params.push(patch.currency);
      sets.push(`currency = $${params.length}`);
    }
    if (patch.stock !== undefined) {
      params.push(patch.stock);
      sets.push(`stock = $${params.length}`);
    }
    if (sets.length === 0) {
      return this.findById(id);
    }
    params.push(id);
    const rows = await this.db.query<ProductRow>(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $${params.length}::uuid
       RETURNING ${PRODUCT_COLUMNS}`,
      params,
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async tryReserveStock(lines: readonly StockLine[]): Promise<boolean> {
    try {
      await this.db.withTransaction(async (client) => {
        for (const line of lines) {
          const result = await client.query(
            'UPDATE products SET stock = stock - $2 WHERE id = $1::uuid AND stock >= $2',
            [line.productId, line.quantity],
          );
          if ((result.rowCount ?? 0) === 0) {
            throw new StockReservationFailed();
          }
        }
      });
      return true;
    } catch (error) {
      if (error instanceof StockReservationFailed) {
        return false;
      }
      throw error;
    }
  }

  async releaseStock(lines: readonly StockLine[]): Promise<void> {
    await this.db.withTransaction(async (client) => {
      for (const line of lines) {
        await client.query('UPDATE products SET stock = stock + $2 WHERE id = $1::uuid', [
          line.productId,
          line.quantity,
        ]);
      }
    });
  }
}
