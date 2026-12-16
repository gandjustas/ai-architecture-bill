import type { CartItem } from '../domain/cart.js';
import type { TransactionHandle } from '../../../shared/transaction.js';

/** Persistence port for the buyer's cart. */
export interface CartsRepository {
  get(userId: string, exec?: TransactionHandle): Promise<CartItem[]>;
  add(userId: string, productId: string, quantity: number, exec?: TransactionHandle): Promise<void>;
  remove(userId: string, productId: string, exec?: TransactionHandle): Promise<void>;
  clear(userId: string, exec?: TransactionHandle): Promise<void>;
}
