import {
  GetProductsByIds,
  ReleaseStock,
  ReserveStock,
} from '../../catalog/application/usecases';
import { CatalogPort, StockItem } from '../application/ports';
import { ProductSnapshot } from '../domain/order';

/** Adapts the catalog context's use cases to the port declared by the orders context. */
export class CatalogAdapter implements CatalogPort {
  constructor(
    private readonly getProducts: GetProductsByIds,
    private readonly reserve: ReserveStock,
    private readonly release: ReleaseStock,
  ) {}

  async getProductsByIds(ids: string[]): Promise<ProductSnapshot[]> {
    const products = await this.getProducts.execute(ids);
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      priceKopecks: p.priceKopecks,
      currency: p.currency,
    }));
  }

  reserveStock(items: StockItem[]): Promise<void> {
    return this.reserve.execute(items);
  }

  releaseStock(items: StockItem[]): Promise<void> {
    return this.release.execute(items);
  }
}
