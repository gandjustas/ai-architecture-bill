import { Cart } from '../../domain/cart';

export interface CartRepository {
  get(userId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
  clear(userId: string): Promise<void>;
}
