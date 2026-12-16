import { Currency } from '../../../shared/domain/money';
import { StockItem } from '../domain/product';

export interface ProductInfo {
  id: string;
  name: string;
  priceKopecks: number;
  currency: Currency;
}

/** Public interface of the catalog context for other bounded contexts. */
export interface CatalogApi {
  getProductsInfo(ids: string[]): Promise<ProductInfo[]>;
  reserveStock(items: StockItem[]): Promise<void>;
  releaseStock(items: StockItem[]): Promise<void>;
}
