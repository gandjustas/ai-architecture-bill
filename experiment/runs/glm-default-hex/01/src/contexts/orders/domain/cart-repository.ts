import { Cart } from './cart';

/** Port: persistence of carts. Implementation lives in infrastructure. */
export interface CartRepository {
  find(userId: string): Promise<Cart | null>;
  save(cart: Cart): Promise<void>;
  delete(userId: string): Promise<void>;
}
