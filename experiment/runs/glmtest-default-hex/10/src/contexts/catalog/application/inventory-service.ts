import { ConflictError } from '../../../shared/errors';
import { ProductRepository, StockLine } from '../domain/ports';
import { Product } from '../domain/product';

/**
 * Application service of the catalog context used by other contexts (through
 * the composition root adapter) to take stock out of the warehouse.
 */
export class InventoryService {
  constructor(private readonly products: ProductRepository) {}

  async getProduct(productId: string): Promise<Product | null> {
    return this.products.findById(productId);
  }

  async reserve(lines: readonly StockLine[]): Promise<void> {
    if (lines.length === 0) {
      return;
    }
    const reserved = await this.products.tryReserveStock(lines);
    if (!reserved) {
      throw new ConflictError('insufficient stock');
    }
  }

  async release(lines: readonly StockLine[]): Promise<void> {
    if (lines.length === 0) {
      return;
    }
    await this.products.releaseStock(lines);
  }
}
