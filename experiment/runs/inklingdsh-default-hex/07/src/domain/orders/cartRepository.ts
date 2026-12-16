import { CartItem } from './cartItem';

/** Repository port for the cart. Implemented in infrastructure (orders context). */
export interface CartRepository {
  findByUserId(userId: string): Promise<CartItem[]>;
  /** Adds `quantity` units to the line for (userId, productId), creating it if needed. */
  addLine(userId: string, productId: string, quantity: number): Promise<CartItem>;
  remove(userId: string, productId: string): Promise<void>;
  clear(userId: string): Promise<void>;
}
