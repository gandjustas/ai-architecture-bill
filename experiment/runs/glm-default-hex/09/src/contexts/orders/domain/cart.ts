import { ValidationError } from '../../../shared/domain/errors';

export const MAX_QUANTITY_PER_PRODUCT = 99;

export class CartItem {
  constructor(
    public readonly productId: string,
    public quantity: number,
  ) {}
}

/** Aggregate: the buyer's cart. Prices are resolved at checkout, not stored here. */
export class Cart {
  private constructor(
    public readonly userId: string,
    private readonly itemsMap: Map<string, CartItem>,
  ) {}

  static empty(userId: string): Cart {
    return new Cart(userId, new Map());
  }

  static rehydrate(
    userId: string,
    items: readonly { productId: string; quantity: number }[],
  ): Cart {
    const map = new Map<string, CartItem>();
    for (const item of items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError('Cart item quantity must be a positive integer');
      }
      map.set(item.productId, new CartItem(item.productId, item.quantity));
    }
    return new Cart(userId, map);
  }

  get items(): readonly CartItem[] {
    return Array.from(this.itemsMap.values());
  }

  get isEmpty(): boolean {
    return this.itemsMap.size === 0;
  }

  quantityOf(productId: string): number {
    return this.itemsMap.get(productId)?.quantity ?? 0;
  }

  add(productId: string, quantity: number): void {
    this.assertQuantity(quantity);
    const current = this.quantityOf(productId);
    if (current + quantity > MAX_QUANTITY_PER_PRODUCT) {
      throw new ValidationError(`Quantity per product is limited to ${MAX_QUANTITY_PER_PRODUCT}`);
    }
    this.itemsMap.set(productId, new CartItem(productId, current + quantity));
  }

  setQuantity(productId: string, quantity: number): void {
    this.assertQuantity(quantity);
    if (!this.itemsMap.has(productId)) {
      throw new ValidationError('The product is not in the cart');
    }
    this.itemsMap.set(productId, new CartItem(productId, quantity));
  }

  remove(productId: string): void {
    this.itemsMap.delete(productId);
  }

  private assertQuantity(quantity: number): void {
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new ValidationError('Quantity must be a positive integer');
    }
  }
}
