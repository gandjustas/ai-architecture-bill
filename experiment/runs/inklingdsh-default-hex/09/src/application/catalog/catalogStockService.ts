import { ProductRepository } from '../../domain/catalog/productRepository';
import { StockManager } from '../orders/ports/stockManager';

/**
 * Catalog-context implementation of the orders context's StockManager port.
 * Lives in the catalog application layer; wired together in the composition root.
 */
export class CatalogStockService implements StockManager {
  constructor(private readonly products: ProductRepository) {}

  async decrement(productId: string, quantity: number): Promise<void> {
    await this.products.decrementStock(productId, quantity);
  }

  async increment(productId: string, quantity: number): Promise<void> {
    await this.products.incrementStock(productId, quantity);
  }
}
