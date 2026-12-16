/**
 * Порт: что контексту orders нужно от каталога. Описан в терминах orders;
 * адаптер (infrastructure/CatalogApiGateway) переводит его на опубликованный API каталога.
 */
export interface CatalogProduct {
  readonly productId: string;
  readonly name: string;
  readonly priceKopecks: number;
  readonly stock: number;
}

export interface ProductQuantity {
  readonly productId: string;
  readonly quantity: number;
}

export interface ReservedProduct {
  readonly productId: string;
  readonly name: string;
  readonly unitPriceKopecks: number;
  readonly quantity: number;
}

export interface CatalogGateway {
  getProducts(productIds: readonly string[]): Promise<CatalogProduct[]>;
  /** Списывает остатки атомарно; бросает ошибку, если чего-то не хватает. */
  reserve(lines: readonly ProductQuantity[]): Promise<ReservedProduct[]>;
  release(lines: readonly ProductQuantity[]): Promise<void>;
}
