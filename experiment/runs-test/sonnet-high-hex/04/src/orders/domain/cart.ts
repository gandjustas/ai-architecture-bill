import { notFoundError, validationError } from '../../shared/kernel/errors';
import { requireInteger } from '../../shared/kernel/validation';

export const MAX_LINE_QUANTITY = 10_000;
export const MAX_CART_LINES = 100;

export interface CartItem {
  readonly productId: string;
  readonly quantity: number;
}

/** A customer's shopping cart: product ids and quantities only; prices come from the catalog. */
export class Cart {
  private lines: CartItem[];

  private constructor(
    readonly userId: string,
    items: CartItem[],
  ) {
    this.lines = items;
  }

  static empty(userId: string): Cart {
    return new Cart(userId, []);
  }

  static restore(userId: string, items: CartItem[]): Cart {
    return new Cart(userId, [...items]);
  }

  get items(): readonly CartItem[] {
    return this.lines;
  }

  isEmpty(): boolean {
    return this.lines.length === 0;
  }

  /** Adds `quantity` units, merging with an existing line for the same product. */
  add(productId: string, quantity: unknown): void {
    const qty = requireInteger(quantity, 'quantity', { min: 1, max: MAX_LINE_QUANTITY });
    const existing = this.lines.find((line) => line.productId === productId);
    if (existing) {
      this.assertLineQuantity(existing.quantity + qty);
      this.lines = this.lines.map((line) =>
        line === existing ? { productId, quantity: existing.quantity + qty } : line,
      );
      return;
    }
    if (this.lines.length >= MAX_CART_LINES) {
      throw validationError('cart_full', `A cart can hold at most ${MAX_CART_LINES} different products`);
    }
    this.lines = [...this.lines, { productId, quantity: qty }];
  }

  /** Sets the exact quantity of an existing line. */
  setQuantity(productId: string, quantity: unknown): void {
    const qty = requireInteger(quantity, 'quantity', { min: 1, max: MAX_LINE_QUANTITY });
    if (!this.lines.some((line) => line.productId === productId)) {
      throw notFoundError('cart_item_not_found', 'This product is not in the cart');
    }
    this.lines = this.lines.map((line) => (line.productId === productId ? { productId, quantity: qty } : line));
  }

  remove(productId: string): void {
    if (!this.lines.some((line) => line.productId === productId)) {
      throw notFoundError('cart_item_not_found', 'This product is not in the cart');
    }
    this.lines = this.lines.filter((line) => line.productId !== productId);
  }

  clear(): void {
    this.lines = [];
  }

  private assertLineQuantity(total: number): void {
    if (total > MAX_LINE_QUANTITY) {
      throw validationError('invalid_quantity', `quantity per product must be at most ${MAX_LINE_QUANTITY}`);
    }
  }
}
