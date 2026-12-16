import { ConflictError } from '../../shared/kernel/errors';
import { assertNonNegativeInt, assertPositiveInt } from '../../shared/kernel/guards';

export const MAX_LINE_QUANTITY = 1000;

export interface CartLine {
  productId: string;
  quantity: number;
}

export class Cart {
  private constructor(
    readonly customerId: string,
    private readonly quantities: Map<string, number>,
  ) {}

  static empty(customerId: string): Cart {
    return new Cart(customerId, new Map());
  }

  static restore(customerId: string, lines: CartLine[]): Cart {
    return new Cart(customerId, new Map(lines.map((l) => [l.productId, l.quantity] as const)));
  }

  get lines(): CartLine[] {
    return [...this.quantities].map(([productId, quantity]) => ({ productId, quantity }));
  }

  isEmpty(): boolean {
    return this.quantities.size === 0;
  }

  quantityOf(productId: string): number {
    return this.quantities.get(productId) ?? 0;
  }

  add(productId: string, quantity: number): void {
    assertPositiveInt(quantity, 'quantity');
    this.setQuantity(productId, this.quantityOf(productId) + quantity);
  }

  /** quantity = 0 удаляет позицию. */
  setQuantity(productId: string, quantity: number): void {
    assertNonNegativeInt(quantity, 'quantity');
    if (quantity > MAX_LINE_QUANTITY) {
      throw new ConflictError(`Quantity per item must not exceed ${MAX_LINE_QUANTITY}`, 'QUANTITY_LIMIT');
    }
    if (quantity === 0) this.quantities.delete(productId);
    else this.quantities.set(productId, quantity);
  }

  remove(productId: string): void {
    this.quantities.delete(productId);
  }

  clear(): void {
    this.quantities.clear();
  }
}
