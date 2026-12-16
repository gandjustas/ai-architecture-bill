import { CatalogApi } from '../../catalog/public-api';
import { CatalogGateway, ProductInfo, ReservedLine } from '../application/ports';

/**
 * Адаптер порта CatalogGateway: переводит запросы orders в вызовы публичного контракта catalog.
 * Единственное место контекста orders, которое знает о существовании catalog.
 */
export class CatalogGatewayAdapter implements CatalogGateway {
  constructor(private readonly catalog: CatalogApi) {}

  findProducts(productIds: string[]): Promise<ProductInfo[]> {
    return this.catalog.findProducts(productIds);
  }

  reserve(items: { productId: string; quantity: number }[]): Promise<ReservedLine[]> {
    return this.catalog.reserveStock(items);
  }

  release(items: { productId: string; quantity: number }[]): Promise<void> {
    return this.catalog.releaseStock(items);
  }
}
