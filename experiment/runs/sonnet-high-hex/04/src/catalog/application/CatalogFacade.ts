import { NotFoundError } from '../../shared/kernel/errors';
import { Clock } from '../../shared/kernel/ports';
import { Product } from '../domain/Product';
import { CatalogApi, ProductSnapshot, ReservedItem, StockItem } from '../public-api';
import { ProductRepository } from './ports';

/** Реализация публичного контракта каталога для других контекстов. */
export class CatalogFacade implements CatalogApi {
  constructor(
    private readonly products: ProductRepository,
    private readonly clock: Clock,
  ) {}

  async findProducts(productIds: string[]): Promise<ProductSnapshot[]> {
    const found = await this.products.findByIds(unique(productIds));
    return found.map((p) => ({
      productId: p.id,
      name: p.name,
      unitPriceKopecks: p.priceKopecks,
      currency: p.currency,
      available: p.stock,
    }));
  }

  async reserveStock(items: StockItem[]): Promise<ReservedItem[]> {
    const products = await this.loadLocked(items);
    const now = this.clock.now();
    const reserved: ReservedItem[] = [];

    for (const item of items) {
      const product = products.get(item.productId) as Product;
      product.reserve(item.quantity, now);
      reserved.push({
        productId: product.id,
        name: product.name,
        unitPriceKopecks: product.priceKopecks,
        currency: product.currency,
        quantity: item.quantity,
      });
    }
    for (const product of products.values()) await this.products.save(product);
    return reserved;
  }

  async releaseStock(items: StockItem[]): Promise<void> {
    const products = await this.loadLocked(items);
    const now = this.clock.now();
    for (const item of items) {
      (products.get(item.productId) as Product).release(item.quantity, now);
    }
    for (const product of products.values()) await this.products.save(product);
  }

  private async loadLocked(items: StockItem[]): Promise<Map<string, Product>> {
    const found = await this.products.findByIdsForUpdate(unique(items.map((i) => i.productId)));
    const byId = new Map(found.map((p) => [p.id, p] as const));
    for (const item of items) {
      if (!byId.has(item.productId)) throw new NotFoundError(`Product ${item.productId} not found`);
    }
    return byId;
  }
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}
