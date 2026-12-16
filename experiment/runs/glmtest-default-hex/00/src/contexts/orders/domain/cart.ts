import { NotFoundError, ValidationError } from '../../../shared/errors';

export interface CartLine {
  productId: string;
  quantity: number;
}

export function validateQuantity(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) {
    throw new ValidationError('quantity must be a positive integer');
  }
  return raw;
}

/** Cart aggregate: one cart per customer, lines merged per product. */
export class Cart {
  private constructor(
    readonly userId: string,
    private readonly lines: CartLine[],
  ) {}

  static empty(userId: string): Cart {
    return new Cart(userId, []);
  }

  static fromLines(userId: string, lines: readonly CartLine[]): Cart {
    return new Cart(userId, lines.map((line) => ({ ...line })));
  }

  get items(): readonly CartLine[] {
    return this.lines;
  }

  add(productId: string, quantity: unknown): void {
    const qty = validateQuantity(quantity);
    if (typeof productId !== 'string' || productId.trim().length === 0) {
      throw new ValidationError('productId is required');
    }
    const id = productId.trim();
    const existing = this.lines.find((line) => line.productId === id);
    if (existing) {
      existing.quantity += qty;
    } else {
      this.lines.push({ productId: id, quantity: qty });
    }
  }

  remove(productId: string): void {
    const index = this.lines.findIndex((line) => line.productId === productId);
    if (index === -1) {
      throw new NotFoundError('product is not in the cart');
    }
    this.lines.splice(index, 1);
  }
}
