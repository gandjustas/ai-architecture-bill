import { InsufficientStockError, ProductNotFoundError, type CatalogApi } from '../../catalog';
import type { CatalogGateway, CatalogProduct, ReservationResult, StockLine } from '../../orders';

/**
 * Anti-corruption layer: реализует порт контекста orders через публичный
 * интерфейс контекста catalog и переводит его ошибки в язык orders.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  async getProducts(ids: readonly string[]): Promise<CatalogProduct[]> {
    return this.catalog.getProducts(ids);
  }

  async reserve(lines: readonly StockLine[]): Promise<ReservationResult> {
    try {
      await this.catalog.reserveStock(lines);
      return { ok: true };
    } catch (error) {
      if (error instanceof ProductNotFoundError) {
        return { ok: false, reason: 'not_found', productId: error.productId };
      }
      if (error instanceof InsufficientStockError) {
        return { ok: false, reason: 'insufficient_stock', productId: error.productId, requested: error.requested, available: error.available };
      }
      throw error;
    }
  }

  release(lines: readonly StockLine[]): Promise<void> {
    return this.catalog.releaseStock(lines);
  }
}
