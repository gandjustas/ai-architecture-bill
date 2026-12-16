import { StockItem } from '../domain/product';
import { CatalogApi, ProductInfo } from './catalog-api';
import { GetProductsInfo } from './use-cases/get-products-info';
import { ReleaseStock } from './use-cases/release-stock';
import { ReserveStock } from './use-cases/reserve-stock';

export class CatalogFacade implements CatalogApi {
  constructor(
    private readonly getProductsInfoUseCase: GetProductsInfo,
    private readonly reserveStockUseCase: ReserveStock,
    private readonly releaseStockUseCase: ReleaseStock
  ) {}

  getProductsInfo(ids: string[]): Promise<ProductInfo[]> {
    return this.getProductsInfoUseCase.execute(ids);
  }

  reserveStock(items: StockItem[]): Promise<void> {
    return this.reserveStockUseCase.execute(items);
  }

  releaseStock(items: StockItem[]): Promise<void> {
    return this.releaseStockUseCase.execute(items);
  }
}
