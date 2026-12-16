import type { Clock, TransactionManager } from '../../shared/application/ports';
import { assertPositiveInteger } from '../../shared/domain/Guard';
import type { ReservedLine, StockLine } from '../api/CatalogApi';
import { ProductNotFoundError } from '../domain/errors';
import type { Product } from '../domain/Product';
import type { ProductRepository } from '../domain/ProductRepository';

/** Склеивает повторяющиеся позиции и сортирует их по id (детерминированный порядок блокировок). */
function normalize(lines: readonly StockLine[]): StockLine[] {
  const merged = new Map<string, number>();
  for (const line of lines) {
    assertPositiveInteger(line.quantity, 'quantity');
    merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.quantity);
  }
  return [...merged.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([productId, quantity]) => ({ productId, quantity }));
}

async function lockAll(products: ProductRepository, lines: readonly StockLine[]): Promise<Map<string, Product>> {
  const locked = await products.lockByIds(lines.map((line) => line.productId));
  const byId = new Map(locked.map((product) => [product.id, product]));
  for (const line of lines) {
    if (!byId.has(line.productId)) throw new ProductNotFoundError(line.productId);
  }
  return byId;
}

export class ReserveStock {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(lines: readonly StockLine[]): Promise<ReservedLine[]> {
    const normalized = normalize(lines);
    return this.tx.runInTransaction(async () => {
      const byId = await lockAll(this.products, normalized);
      const now = this.clock.now();
      const reserved: ReservedLine[] = [];
      for (const line of normalized) {
        const product = byId.get(line.productId)!;
        product.reserve(line.quantity, now);
        await this.products.update(product);
        reserved.push({
          productId: product.id,
          name: product.name,
          unitPriceMinor: product.price.amountMinor,
          currency: product.price.currency,
          quantity: line.quantity,
        });
      }
      return reserved;
    });
  }
}

export class ReleaseStock {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(lines: readonly StockLine[]): Promise<void> {
    const normalized = normalize(lines);
    await this.tx.runInTransaction(async () => {
      const byId = await lockAll(this.products, normalized);
      const now = this.clock.now();
      for (const line of normalized) {
        const product = byId.get(line.productId)!;
        product.release(line.quantity, now);
        await this.products.update(product);
      }
    });
  }
}
