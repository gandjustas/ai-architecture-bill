import { ConflictError, NotFoundError, ValidationError } from '../../../shared/errors';
import { Actor } from '../../users/domain/user';
import { Cart, validateQuantity } from '../domain/cart';
import { CartRepository, CatalogGateway } from '../domain/ports';

/** Use case: put a product into the customer's cart. */
export class AddItemToCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(
    actor: Actor,
    input: { productId: unknown; quantity: unknown },
  ): Promise<Cart> {
    const productId = requireProductId(input.productId);
    const quantity = validateQuantity(input.quantity);
    const product = await this.catalog.getProduct(productId);
    if (!product) {
      throw new NotFoundError('product not found');
    }
    const lines = await this.carts.getLines(actor.userId);
    const alreadyInCart = lines.find((line) => line.productId === productId)?.quantity ?? 0;
    if (alreadyInCart + quantity > product.stock) {
      throw new ConflictError('requested quantity exceeds available stock');
    }
    const cart = Cart.fromLines(actor.userId, lines);
    cart.add(productId, quantity);
    await this.carts.saveLines(actor.userId, cart.items);
    return cart;
  }
}

function requireProductId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new ValidationError('productId is required');
  }
  return value.trim();
}
