import type { CatalogApi, ProductInfo, ReservedLine, StockLine } from '../api/CatalogApi';
import type { ProductRepository } from '../domain/ProductRepository';
import type { ReleaseStock, ReserveStock } from './stockUseCases';

/** Реализация опубликованного интерфейса каталога поверх его use cases. */
export class CatalogFacade implements CatalogApi {
  constructor(
    private readonly products: ProductRepository,
    private readonly reserveStockUseCase: ReserveStock,
    private readonly releaseStockUseCase: ReleaseStock,
  ) {}

  async findProducts(productIds: readonly string[]): Promise<ProductInfo[]> {
    if (productIds.length === 0) return [];
    const products = await this.products.findByIds([...new Set(productIds)]);
    return products.map((product) => ({
      productId: product.id,
      name: product.name,
      priceMinor: product.price.amountMinor,
      currency: product.price.currency,
      stock: product.stock,
    }));
  }

  reserveStock(lines: readonly StockLine[]): Promise<ReservedLine[]> {
    return this.reserveStockUseCase.execute(lines);
  }

  releaseStock(lines: readonly StockLine[]): Promise<void> {
    return this.releaseStockUseCase.execute(lines);
  }
}
