import { ValidationError } from '../../shared/domain/errors';

export const MAX_LINE_QUANTITY = 10_000;

export interface CartItem {
  readonly productId: string;
  readonly quantity: number;
}

function validQuantity(quantity: number): number {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_LINE_QUANTITY) {
    throw new ValidationError('invalid_quantity', `quantity must be an integer between 1 and ${MAX_LINE_QUANTITY}`);
  }
  return quantity;
}

/** Корзина покупателя: набор позиций «товар — количество». Цены в корзине не хранятся. */
export class Cart {
  private readonly lines: Map<string, number>;

  private constructor(
    readonly customerId: string,
    items: readonly CartItem[],
  ) {
    this.lines = new Map(items.map((i) => [i.productId, i.quantity]));
  }

  static empty(customerId: string): Cart {
    return new Cart(customerId, []);
  }

  static restore(customerId: string, items: readonly CartItem[]): Cart {
    return new Cart(customerId, items);
  }

  get items(): CartItem[] {
    return [...this.lines].map(([productId, quantity]) => ({ productId, quantity }));
  }

  get isEmpty(): boolean {
    return this.lines.size === 0;
  }

  quantityOf(productId: string): number {
    return this.lines.get(productId) ?? 0;
  }

  add(productId: string, quantity: number): void {
    validQuantity(quantity);
    this.lines.set(productId, validQuantity(this.quantityOf(productId) + quantity));
  }

  setQuantity(productId: string, quantity: number): void {
    if (quantity === 0) {
      this.lines.delete(productId);
      return;
    }
    this.lines.set(productId, validQuantity(quantity));
  }

  remove(productId: string): void {
    this.lines.delete(productId);
  }

  clear(): void {
    this.lines.clear();
  }
}
