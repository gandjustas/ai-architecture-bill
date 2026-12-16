import type { Clock, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/money';
import { ProductNotFoundError } from '../domain/errors';
import type { ProductRepository } from '../domain/ProductRepository';

/**
 * Явно объявленный интерфейс контекста catalog для других контекстов.
 * Другие контексты видят только эти типы, а не сущность Product.
 */
export interface ProductInfo {
  readonly id: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
}

export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

export interface CatalogApi {
  getProducts(ids: readonly string[]): Promise<ProductInfo[]>;
  /** Атомарно списывает остатки по всем строкам или не списывает ничего. */
  reserveStock(lines: readonly StockLine[]): Promise<void>;
  /** Возвращает остатки на склад. */
  releaseStock(lines: readonly StockLine[]): Promise<void>;
}

export class CatalogService implements CatalogApi {
  constructor(
    private readonly products: ProductRepository,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async getProducts(ids: readonly string[]): Promise<ProductInfo[]> {
    const products = await this.products.findByIds([...new Set(ids)]);
    return products.map((p) => ({ id: p.id, name: p.name, priceKopecks: p.priceKopecks, currency: p.currency, stock: p.stock }));
  }

  reserveStock(lines: readonly StockLine[]): Promise<void> {
    return this.changeStock(lines, 'reserve');
  }

  releaseStock(lines: readonly StockLine[]): Promise<void> {
    return this.changeStock(lines, 'release');
  }

  private changeStock(lines: readonly StockLine[], op: 'reserve' | 'release'): Promise<void> {
    const merged = mergeLines(lines);
    return this.tx.run(async () => {
      const products = await this.products.findByIdsForUpdate([...merged.keys()]);
      const byId = new Map(products.map((p) => [p.id, p]));
      const now = this.clock.now();
      for (const [productId, quantity] of merged) {
        const product = byId.get(productId);
        if (!product) throw new ProductNotFoundError(productId);
        if (op === 'reserve') product.reserve(quantity, now);
        else product.release(quantity, now);
      }
      for (const product of products) {
        await this.products.save(product);
      }
    });
  }
}

function mergeLines(lines: readonly StockLine[]): Map<string, number> {
  const merged = new Map<string, number>();
  for (const line of lines) {
    merged.set(line.productId, (merged.get(line.productId) ?? 0) + line.quantity);
  }
  return merged;
}
