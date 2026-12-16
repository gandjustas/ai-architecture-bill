import { Currency } from '../../shared/domain/currency';
import { ProductRepository } from './ports/ProductRepository';
import { ReleaseStock, ReserveStock, StockItem } from './use-cases/productUseCases';

/** Публичный интерфейс контекста catalog: единственное, что видят другие контексты. */
export interface CatalogProductInfo { id: string; name: string; priceKopecks: number; currency: Currency; stock: number; }

export interface CatalogApi {
  getProducts(ids: string[]): Promise<CatalogProductInfo[]>;
  reserveStock(items: StockItem[]): Promise<void>;
  releaseStock(items: StockItem[]): Promise<void>;
}

export class CatalogFacade implements CatalogApi {
  constructor(
    private readonly repo: ProductRepository,
    private readonly reserve: ReserveStock,
    private readonly release: ReleaseStock,
  ) {}

  async getProducts(ids: string[]): Promise<CatalogProductInfo[]> {
    return (await this.repo.findByIds(ids)).map(p => ({
      id: p.id, name: p.name, priceKopecks: p.priceKopecks, currency: p.currency, stock: p.stock,
    }));
  }
  reserveStock(items: StockItem[]) { return this.reserve.execute(items); }
  releaseStock(items: StockItem[]) { return this.release.execute(items); }
}
