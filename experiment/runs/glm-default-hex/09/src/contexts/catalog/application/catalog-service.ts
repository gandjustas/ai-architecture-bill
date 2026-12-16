import { InsufficientStockError } from '../../domain/errors';
import { ProductRepository } from '../../domain/product-repository';
import { CatalogApi, CatalogProductSnapshot, CatalogReservation } from './catalog-api';

/**
 * Application service that the catalog context exposes to other contexts.
 * Bound to foreign ports via adapters in the composition root.
 */
export class CatalogService implements CatalogApi {
  constructor(private readonly products: ProductRepository) {}

  async getSnapshots(productIds: readonly string[]): Promise<Map<string, CatalogProductSnapshot>> {
    const products = await this.products.findByIds(productIds);
    const snapshots = new Map<string, CatalogProductSnapshot>();
    for (const product of products) {
      snapshots.set(product.id, {
        productId: product.id,
        title: product.title,
        priceMinor: product.priceMinor,
        currency: product.currency,
        availableStock: product.stock,
      });
    }
    return snapshots;
  }

  async reserveStock(items: readonly CatalogReservation[]): Promise<void> {
    const reserved = await this.products.reserveStock(items);
    if (!reserved) {
      throw new InsufficientStockError('Not enough stock for one or more products');
    }
  }

  async releaseStock(items: readonly CatalogReservation[]): Promise<void> {
    await this.products.releaseStock(items);
  }
}
