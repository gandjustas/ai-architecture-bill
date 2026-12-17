import { Cart } from '../../domain/cart';
import { CartRepository } from '../ports';

export interface RemoveFromCartInput {
  userId: string;
  productId: string;
}

/** Use case: убрать товар из корзины. */
export class RemoveFromCart {
  constructor(private readonly carts: CartRepository) {}

  async execute(input: RemoveFromCartInput): Promise<Cart> {
    const cart = await this.carts.findByUserId(input.userId);
    cart.remove(input.productId);
    await this.carts.save(cart);
    return cart;
  }
}
