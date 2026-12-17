import { Cart } from '../../domain/cart';
import { CartRepository } from '../ports';

export interface GetCartInput {
  userId: string;
}

/** Use case: просмотр корзины покупателя. */
export class GetCart {
  constructor(private readonly carts: CartRepository) {}

  async execute(input: GetCartInput): Promise<Cart> {
    return this.carts.findByUserId(input.userId);
  }
}
