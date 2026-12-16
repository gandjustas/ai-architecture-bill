import { notFoundError } from '../../shared/kernel/errors';
import { Clock } from '../../shared/kernel/ports';
import { ProductRepository } from './ports';
import { CatalogApi, ProductSnapshot, StockLine } from '../index';

/**
 * Implementation of the catalog's public API (the only way other contexts reach
 * the catalog). Stock operations must be called inside the caller's transaction so
 * they commit or roll back together with the caller's own changes.
 */
export class CatalogService implements CatalogApi {
  constructor(private readonly deps: { products: ProductRepository; clock: Clock }) {}

  async findProducts(ids: string[]): Promise<ProductSnapshot[]> {
    const products = await this.deps.products.findByIds(ids);
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      priceKopecks: p.priceKopecks,
      currency: p.currency,
      stock: p.stock,
    }));
  }

  async reserveStock(lines: StockLine[]): Promise<void> {
    await this.adjust(lines, (product, quantity, now) => product.reserve(quantity, now));
  }

  async releaseStock(lines: StockLine[]): Promise<void> {
    await this.adjust(lines, (product, quantity, now) => product.release(quantity, now));
  }

  private async adjust(
    lines: StockLine[],
    apply: (
      product: Awaited<ReturnType<ProductRepository['findByIdsForUpdate']>>[number],
      quantity: number,
      now: Date,
    ) => void,
  ): Promise<void> {
    const totals = new Map<string, number>();
    for (const line of lines) {
      totals.set(line.productId, (totals.get(line.productId) ?? 0) + line.quantity);
    }
    const products = await this.deps.products.findByIdsForUpdate([...totals.keys()]);
    const byId = new Map(products.map((p) => [p.id, p]));
    const now = this.deps.clock.now();
    for (const [productId, quantity] of totals) {
      const product = byId.get(productId);
      if (!product) {
        throw notFoundError('product_not_found', `Product ${productId} not found`);
      }
      apply(product, quantity, now);
    }
    for (const product of products) {
      await this.deps.products.save(product);
    }
  }
}
