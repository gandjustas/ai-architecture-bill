import { Cart } from '../../domain/cart';
import { CartRepository } from '../ports/cart-repository';

export class GetCart {
  constructor(private readonly carts: CartRepository) {}

  execute(userId: string): Promise<Cart> {
    return this.carts.get(userId);
  }
}
