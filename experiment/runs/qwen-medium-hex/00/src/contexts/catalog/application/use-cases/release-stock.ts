import { assertValidStockItems, StockItem } from '../../domain/product';
import { ProductRepository } from '../ports/product-repository';

export class ReleaseStock {
  constructor(private readonly products: ProductRepository) {}

  async execute(items: StockItem[]): Promise<void> {
    assertValidStockItems(items);
    await this.products.releaseStock(items);
  }
}
