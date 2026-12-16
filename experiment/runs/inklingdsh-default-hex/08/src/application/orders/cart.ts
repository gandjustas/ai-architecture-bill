import { CartRepository } from '../../domain/orders/cartRepository';
import { Currency } from '../../domain/shared/currency';
import { CatalogQueries } from './ports/catalogQueries';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';

export interface AddToCartCommand {
  readonly userId: string;
  readonly productId: string;
  readonly quantity: number;
}

export interface CartLineDto {
  readonly productId: string;
  readonly productName: string;
  readonly unitPriceKopecks: number;
  readonly currency: Currency;
  readonly quantity: number;
  readonly lineTotalKopecks: number;
}

export class AddToCartUseCase {
  constructor(
    private readonly catalog: CatalogQueries,
    private readonly carts: CartRepository,
  ) {}

  async execute(command: AddToCartCommand): Promise<void> {
    if (!command.userId) throw new ValidationError('userId is required');
    if (!command.productId) throw new ValidationError('productId is required');
    if (!Number.isInteger(command.quantity) || command.quantity <= 0) {
      throw new ValidationError('quantity must be a positive integer');
    }
    const product = await this.catalog.getProduct(command.productId);
    if (!product) throw new NotFoundError('Product', command.productId);
    if (product.stock <= 0) throw new ValidationError('Product is out of stock');

    await this.carts.addLine(command.userId, command.productId, command.quantity);
  }
}

export class GetCartUseCase {
  constructor(
    private readonly catalog: CatalogQueries,
    private readonly carts: CartRepository,
  ) {}

  async execute(userId: string): Promise<CartLineDto[]> {
    if (!userId) throw new ValidationError('userId is required');
    const items = await this.carts.findByUserId(userId);
    const lines: CartLineDto[] = [];
    for (const item of items) {
      const product = await this.catalog.getProduct(item.productId);
      if (!product) continue; // skip stale lines for deleted products
      lines.push({
        productId: product.id,
        productName: product.name,
        unitPriceKopecks: product.priceKopecks,
        currency: product.currency,
        quantity: item.quantity,
        lineTotalKopecks: product.priceKopecks * item.quantity,
      });
    }
    return lines;
  }
}

export class RemoveFromCartUseCase {
  constructor(private readonly carts: CartRepository) {}

  async execute(userId: string, productId: string): Promise<void> {
    if (!userId) throw new ValidationError('userId is required');
    if (!productId) throw new ValidationError('productId is required');
    await this.carts.remove(userId, productId);
  }
}
