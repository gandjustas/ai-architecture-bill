import { notFound } from '../../shared/domain/errors';
import { assertPositiveInt } from '../../shared/domain/money';

export interface CartLine {
  productId: string;
  quantity: number;
}

export class Cart {
  private readonly items: Map<string, number>;

  constructor(
    readonly customerId: string,
    lines: CartLine[] = [],
  ) {
    this.items = new Map(lines.map((l) => [l.productId, l.quantity]));
  }

  get lines(): CartLine[] {
    return [...this.items.entries()].map(([productId, quantity]) => ({ productId, quantity }));
  }

  get isEmpty(): boolean {
    return this.items.size === 0;
  }

  has(productId: string): boolean {
    return this.items.has(productId);
  }

  quantityOf(productId: string): number {
    return this.items.get(productId) ?? 0;
  }

  add(productId: string, quantity: unknown): void {
    assertPositiveInt(quantity, 'quantity');
    this.items.set(productId, this.quantityOf(productId) + quantity);
  }

  changeQuantity(productId: string, quantity: unknown): void {
    if (!this.items.has(productId)) throw notFound('product is not in the cart');
    assertPositiveInt(quantity, 'quantity');
    this.items.set(productId, quantity);
  }

  remove(productId: string): void {
    if (!this.items.delete(productId)) throw notFound('product is not in the cart');
  }

  clear(): void {
    this.items.clear();
  }
}
