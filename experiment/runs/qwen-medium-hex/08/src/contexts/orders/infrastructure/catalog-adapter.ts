import { CatalogApi } from '../../catalog/application/catalog-api';
import {
  CatalogPort,
  CatalogProductInfo,
  CatalogStockItem,
} from '../application/ports/catalog-port';

export class CatalogAdapter implements CatalogPort {
  constructor(private readonly catalog: CatalogApi) {}

  getProductsInfo(ids: string[]): Promise<CatalogProductInfo[]> {
    return this.catalog.getProductsInfo(ids);
  }

  reserveStock(items: CatalogStockItem[]): Promise<void> {
    return this.catalog.reserveStock(items);
  }

  releaseStock(items: CatalogStockItem[]): Promise<void> {
    return this.catalog.releaseStock(items);
  }
}
