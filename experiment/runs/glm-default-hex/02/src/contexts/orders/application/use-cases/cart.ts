import { Actor } from '../../../../shared/domain/actor';
import { NotFoundError, ValidationError } from '../../../../shared/domain/errors';
import { Cart, MAX_QUANTITY_PER_PRODUCT } from '../../domain/cart';
import { CartRepository } from '../../domain/cart-repository';
import { InsufficientStockError, ProductUnavailableError } from '../../domain/errors';
import { CartDto, CartItemDto } from '../dto';
import { CatalogGateway, CatalogItemSnapshot } from '../ports/catalog-gateway';

export class ViewCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor): Promise<CartDto> {
    const cart = (await this.carts.find(actor.userId)) ?? Cart.empty(actor.userId);
    const productIds = cart.items.map((item) => item.productId);
    let snapshots: Map<string, CatalogItemSnapshot> = new Map();
    if (productIds.length > 0) {
      snapshots = await this.catalog.getSnapshots(productIds);
    }
    const items: CartItemDto[] = cart.items.map((item) => {
      const snapshot = snapshots.get(item.productId);
      if (!snapshot) {
        return {
          productId: item.productId,
          title: '(product unavailable)',
          unitPriceKopecks: 0,
          availableStock: 0,
          quantity: item.quantity,
          subtotalKopecks: 0,
        };
      }
      return {
        productId: item.productId,
        title: snapshot.title,
        unitPriceKopecks: snapshot.priceKopecks,
        availableStock: snapshot.availableStock,
        quantity: item.quantity,
        subtotalKopecks: snapshot.priceKopecks * item.quantity,
      };
    });
    const totalKopecks = items.reduce((sum, item) => sum + item.subtotalKopecks, 0);
    return { items, totalKopecks };
  }
}

export class AddToCart {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor, input: { productId: string; quantity: number }): Promise<void> {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    if (input.quantity > MAX_QUANTITY_PER_PRODUCT) {
      throw new ValidationError(`Quantity per product is limited to ${MAX_QUANTITY_PER_PRODUCT}`);
    }
    const snapshots = await this.catalog.getSnapshots([input.productId]);
    const snapshot = snapshots.get(input.productId);
    if (!snapshot) {
      throw new ProductUnavailableError(input.productId);
    }
    const cart = (await this.carts.find(actor.userId)) ?? Cart.empty(actor.userId);
    const currentQuantity = cart.quantityOf(input.productId);
    if (currentQuantity + input.quantity > snapshot.availableStock) {
      throw new InsufficientStockError(
        `Only ${snapshot.availableStock} unit(s) of "${snapshot.title}" are available`,
        { productId: input.productId, available: snapshot.availableStock },
      );
    }
    cart.add(input.productId, input.quantity);
    await this.carts.save(cart);
  }
}

export class UpdateCartItem {
  constructor(
    private readonly carts: CartRepository,
    private readonly catalog: CatalogGateway,
  ) {}

  async execute(actor: Actor, input: { productId: string; quantity: number }): Promise<void> {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
    const cart = await this.carts.find(actor.userId);
    if (!cart || cart.quantityOf(input.productId) === 0) {
      throw new NotFoundError('The product is not in the cart');
    }
    const snapshots = await this.catalog.getSnapshots([input.productId]);
    const snapshot = snapshots.get(input.productId);
    if (!snapshot) {
      throw new ProductUnavailableError(input.productId);
    }
    if (input.quantity > snapshot.availableStock) {
      throw new InsufficientStockError(
        `Only ${snapshot.availableStock} unit(s) of "${snapshot.title}" are available`,
        { productId: input.productId, available: snapshot.availableStock },
      );
    }
    cart.setQuantity(input.productId, input.quantity);
    await this.carts.save(cart);
  }
}

export class RemoveCartItem {
  constructor(private readonly carts: CartRepository) {}

  async execute(actor: Actor, productId: string): Promise<void> {
    const cart = await this.carts.find(actor.userId);
    if (!cart) {
      return;
    }
    cart.remove(productId);
    await this.carts.save(cart);
  }
}
