import { Cart } from '../../domain/cart';
import { CartRepository, CatalogGateway } from '../ports';
import { NotFoundError, ConflictError, ValidationError } from '../../../../shared/errors';

export interface AddToCartInput {
  userId: string;
  productId: string;
  quantity: number;
}

/** Use case: добавить товар в корзину покупателя. */
export class AddToCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway
  ) {}

  async execute(input: AddToCartInput): Promise<Cart> {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new ValidationError('Количество должно быть положительным целым числом');
    }
    const products = await this.catalog.getProducts([input.productId]);
    const product = products[0];
    if (!product || !product.active) {
      throw new NotFoundError('Товар не найден или недоступен');
    }
    if (product.stock < input.quantity) {
      throw new ConflictError(`Недостаточно остатка: доступно ${product.stock}`);
    }

    const cart = await this.carts.findByUserId(input.userId);
    cart.add(input.productId, input.quantity);
    await this.carts.save(cart);
    return cart;
  }
}
