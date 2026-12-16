import { NotFoundError } from '../../../../shared/domain/errors';
import { Cart, setItemQuantity } from '../../domain/cart';
import { CartRepository } from '../ports/cart-repository';
import { CatalogPort } from '../ports/catalog-port';

export class SetCartItem {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogPort
  ) {}

  async execute(input: { userId: string; productId: string; quantity: number }): Promise<Cart> {
    const products = await this.catalog.getProductsInfo([input.productId]);
    if (products.length === 0) {
      throw new NotFoundError('Product not found');
    }
    const cart = await this.carts.get(input.userId);
    const updated = setItemQuantity(cart, input.productId, input.quantity);
    await this.carts.save(updated);
    return updated;
  }
}
