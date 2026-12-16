import { CatalogApi } from '../../contexts/catalog/application/catalog-api';
import { InsufficientStockError as CatalogInsufficientStockError } from '../../contexts/catalog/domain/errors';
import {
  CatalogGateway,
  CatalogItemSnapshot,
  StockReservation,
} from '../../contexts/orders/application/ports/catalog-gateway';
import { InsufficientStockError as OrderInsufficientStockError } from '../../contexts/orders/domain/errors';

/**
 * Glue adapter (wired in the composition root): implements the orders
 * context's CatalogGateway port on top of the catalog context's published
 * CatalogApi, translating foreign errors into the orders context's own types.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  getSnapshots(productIds: readonly string[]): Promise<Map<string, CatalogItemSnapshot>> {
    return this.catalog.getSnapshots(productIds);
  }

  async reserveStock(items: readonly StockReservation[]): Promise<void> {
    try {
      await this.catalog.reserveStock(items);
    } catch (error) {
      if (error instanceof CatalogInsufficientStockError) {
        throw new OrderInsufficientStockError(error.message, error.details);
      }
      throw error;
    }
  }

  async releaseStock(items: readonly StockReservation[]): Promise<void> {
    await this.catalog.releaseStock(items);
  }
}
