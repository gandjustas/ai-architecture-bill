import type { CatalogApi } from '../../catalog/api/CatalogApi';
import type { CatalogGateway, CatalogProduct, ProductQuantity, ReservedProduct } from '../application/ports';

/** Адаптер (anti-corruption layer): порт orders -> опубликованный API контекста catalog. */
export class CatalogApiGateway implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  async getProducts(productIds: readonly string[]): Promise<CatalogProduct[]> {
    const products = await this.catalog.findProducts(productIds);
    return products.map((p) => ({
      productId: p.productId,
      name: p.name,
      priceMinor: p.priceMinor,
      currency: p.currency,
      stock: p.stock,
    }));
  }

  async reserve(lines: readonly ProductQuantity[]): Promise<ReservedProduct[]> {
    const reserved = await this.catalog.reserveStock(lines);
    return reserved.map((r) => ({
      productId: r.productId,
      name: r.name,
      unitPriceMinor: r.unitPriceMinor,
      currency: r.currency,
      quantity: r.quantity,
    }));
  }

  release(lines: readonly ProductQuantity[]): Promise<void> {
    return this.catalog.releaseStock(lines);
  }
}
