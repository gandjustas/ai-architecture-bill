import { Product, ProductDraft, ProductPatch } from '../domain/product';

export interface StockLine {
  productId: string;
  quantity: number;
}

/** Port: persistence of the product catalog and warehouse stock. */
export interface ProductRepository {
  create(draft: ProductDraft): Promise<Product>;
  findById(id: string): Promise<Product | null>;
  list(): Promise<Product[]>;
  update(id: string, patch: ProductPatch): Promise<Product | null>;
  /**
   * Atomically decreases stock for every line or changes nothing at all.
   * Returns false when any line exceeds the available stock.
   */
  tryReserveStock(lines: readonly StockLine[]): Promise<boolean>;
  /** Returns previously reserved stock back to the warehouse. */
  releaseStock(lines: readonly StockLine[]): Promise<void>;
}
