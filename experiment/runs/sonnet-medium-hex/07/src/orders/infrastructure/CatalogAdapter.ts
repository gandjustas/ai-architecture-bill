import { CatalogApi } from '../../catalog/application/public-api';
import { CatalogPort, ProductSnapshot } from '../application/ports/ports';

/** Адаптер порта orders -> публичный API контекста catalog. */
export class CatalogAdapter implements CatalogPort {
  constructor(private readonly catalog: CatalogApi) {}

  async getProducts(ids: string[]): Promise<ProductSnapshot[]> {
    return (await this.catalog.getProducts(ids)).map(p => ({ id: p.id, name: p.name, priceKopecks: p.priceKopecks, currency: p.currency }));
  }
  reserve(items: { productId: string; quantity: number }[]) { return this.catalog.reserveStock(items); }
  release(items: { productId: string; quantity: number }[]) { return this.catalog.releaseStock(items); }
}
