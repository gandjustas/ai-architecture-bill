import { Actor } from '../../../../shared/domain/actor';
import { NotFoundError, ValidationError } from '../../../../shared/domain/errors';
import { Currency, MinorUnits } from '../../../../shared/domain/money';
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

  /**
   * Cart contents with current catalog data. Items may be in different
   * currencies (checkout is what rejects mixing): `currency`/`totalMinor`
   * are only non-null when all items share one currency.
   */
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
          unitPriceMinor: 0,
          currency: 'RUB',
          availableStock: 0,
          quantity: item.quantity,
          subtotalMinor: 0,
        };
      }
      return {
        productId: item.productId,
        title: snapshot.title,
        unitPriceMinor: snapshot.priceMinor,
        currency: snapshot.currency,
        availableStock: snapshot.availableStock,
        quantity: item.quantity,
        subtotalMinor: snapshot.priceMinor * item.quantity,
      };
    });
    const distinctCurrencies = new Set(items.map((item) => item.currency));
    const currency: Currency | null = distinctCurrencies.size === 1 ? items[0].currency : null;
    const totalMinor: MinorUnits | null =
      currency !== null ? items.reduce((sum, item) => sum + item.subtotalMinor, 0) : null;
    return { items, currency, totalMinor };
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
