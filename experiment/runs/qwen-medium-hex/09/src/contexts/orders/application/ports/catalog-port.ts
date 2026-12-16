import { Currency } from '../../../../shared/domain/money';

export interface CatalogProductInfo {
  id: string;
  name: string;
  priceKopecks: number;
  currency: Currency;
}

export interface CatalogStockItem {
  productId: string;
  quantity: number;
}

/** Port of the orders context towards the catalog context. */
export interface CatalogPort {
  getProductsInfo(ids: string[]): Promise<CatalogProductInfo[]>;
  reserveStock(items: CatalogStockItem[]): Promise<void>;
  releaseStock(items: CatalogStockItem[]): Promise<void>;
}
