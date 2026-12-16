import type { Product } from '../domain/product.js';
import type { Currency } from '../../../shared/currency.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for the catalog context. */
export interface ProductsRepository {
  findAll(exec?: TransactionHandle): Promise<Product[]>;
  findById(id: string, exec?: TransactionHandle): Promise<Product | null>;
  create(
    data: { name: string; priceKopecks: number; stock: number; currency: Currency },
    exec?: TransactionHandle,
  ): Promise<Product>;
  update(
    id: string,
    patch: Partial<Pick<Product, 'name' | 'priceKopecks' | 'stock' | 'currency'>>,
    exec?: TransactionHandle,
  ): Promise<Product>;
}

/** Public interface of the catalog context for other contexts (orders).
 *  The orders context talks only to this interface, never to the
 *  repository or the database directly. */
export interface StockService {
  getStock(productId: string, exec?: TransactionHandle): Promise<number | null>;
  /** Decrements stock atomically; returns false when insufficient stock. */
  decrementStock(
    productId: string,
    quantity: number,
    exec?: TransactionHandle,
  ): Promise<boolean>;
  incrementStock(productId: string, quantity: number, exec?: TransactionHandle): Promise<void>;
}
