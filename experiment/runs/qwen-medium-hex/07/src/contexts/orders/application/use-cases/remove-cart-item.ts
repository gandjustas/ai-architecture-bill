import { Cart, removeItem } from '../../domain/cart';
import { CartRepository } from '../ports/cart-repository';

export class RemoveCartItem {
  constructor(private readonly carts: CartRepository) {}

  async execute(input: { userId: string; productId: string }): Promise<Cart> {
    const cart = await this.carts.get(input.userId);
    const updated = removeItem(cart, input.productId);
    await this.carts.save(updated);
    return updated;
  }
}
