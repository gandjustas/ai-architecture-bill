import { ValidationError } from '../../../shared/errors';
import { Actor } from '../../users/domain/user';
import { Cart } from '../domain/cart';
import { CartRepository } from '../domain/ports';

/** Use case: drop a product line from the customer's cart. */
export class RemoveFromCart {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor, productId: unknown): Promise<Cart> {
    if (typeof productId !== 'string' || productId.trim().length === 0) {
      throw new ValidationError('productId is required');
    }
    const lines = await this.carts.getLines(actor.userId);
    const cart = Cart.fromLines(actor.userId, lines);
    cart.remove(productId.trim());
    await this.carts.saveLines(actor.userId, cart.items);
    return cart;
  }
}
