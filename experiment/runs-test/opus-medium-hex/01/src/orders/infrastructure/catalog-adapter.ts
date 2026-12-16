import { CatalogApi } from '../../catalog/application/catalog-api';
import { CatalogProduct, ProductCatalogPort, ReservedItem } from '../application/ports';

/** Anti-corruption layer: adapts the catalog's published API to the orders port. */
export class CatalogAdapter implements ProductCatalogPort {
  constructor(private readonly catalog: CatalogApi) {}

  findProducts(productIds: string[]): Promise<CatalogProduct[]> {
    return this.catalog.getProducts(productIds);
  }

  reserve(items: { productId: string; quantity: number }[]): Promise<ReservedItem[]> {
    return this.catalog.reserveStock(items);
  }

  release(items: { productId: string; quantity: number }[]): Promise<void> {
    return this.catalog.releaseStock(items);
  }
}
