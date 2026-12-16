import { ValidationError } from '../../shared/domain/errors';
import { assertPositiveInteger } from '../../shared/domain/Guard';

export const MAX_LINE_QUANTITY = 1000;
export const MAX_CART_LINES = 100;

export interface CartLine {
  readonly productId: string;
  readonly quantity: number;
}

/** Корзина покупателя: только товары и количества. Цены фиксируются при оформлении заказа. */
export class Cart {
  private constructor(
    readonly customerId: string,
    private readonly lines: Map<string, number>,
  ) {}

  static empty(customerId: string): Cart {
    return new Cart(customerId, new Map());
  }

  static restore(customerId: string, lines: readonly CartLine[]): Cart {
    const map = new Map<string, number>();
    for (const line of lines) {
      Cart.assertQuantity(line.quantity);
      map.set(line.productId, line.quantity);
    }
    return new Cart(customerId, map);
  }

  get items(): CartLine[] {
    return [...this.lines.entries()].map(([productId, quantity]) => ({ productId, quantity }));
  }

  isEmpty(): boolean {
    return this.lines.size === 0;
  }

  quantityOf(productId: string): number {
    return this.lines.get(productId) ?? 0;
  }

  add(productId: string, quantity: number): void {
    Cart.assertQuantity(quantity);
    this.setQuantity(productId, this.quantityOf(productId) + quantity);
  }

  setQuantity(productId: string, quantity: number): void {
    Cart.assertQuantity(quantity);
    if (!this.lines.has(productId) && this.lines.size >= MAX_CART_LINES) {
      throw new ValidationError(`Cart cannot contain more than ${MAX_CART_LINES} different products`, 'CART_FULL');
    }
    this.lines.set(productId, quantity);
  }

  remove(productId: string): void {
    this.lines.delete(productId);
  }

  clear(): void {
    this.lines.clear();
  }

  private static assertQuantity(quantity: number): void {
    assertPositiveInteger(quantity, 'quantity');
    if (quantity > MAX_LINE_QUANTITY) {
      throw new ValidationError(`quantity must not exceed ${MAX_LINE_QUANTITY}`);
    }
  }
}
