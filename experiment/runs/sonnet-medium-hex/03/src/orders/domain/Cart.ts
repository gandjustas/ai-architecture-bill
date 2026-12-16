import { ValidationError } from '../../shared/domain/errors';

export interface CartItem { productId: string; quantity: number; }

export class Cart {
  private constructor(public readonly userId: string, private items: Map<string, number>) {}

  static empty(userId: string): Cart { return new Cart(userId, new Map()); }
  static restore(userId: string, items: CartItem[]): Cart {
    return new Cart(userId, new Map(items.map(i => [i.productId, i.quantity])));
  }

  add(productId: string, quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity <= 0) throw new ValidationError('Количество должно быть положительным целым');
    this.items.set(productId, (this.items.get(productId) ?? 0) + quantity);
  }

  /** Без quantity удаляет позицию целиком. */
  remove(productId: string, quantity?: number): void {
    const current = this.items.get(productId);
    if (current === undefined) return;
    if (quantity === undefined || quantity >= current) this.items.delete(productId);
    else if (quantity <= 0 || !Number.isSafeInteger(quantity)) throw new ValidationError('Некорректное количество');
    else this.items.set(productId, current - quantity);
  }

  clear(): void { this.items.clear(); }
  isEmpty(): boolean { return this.items.size === 0; }
  list(): CartItem[] {
    return [...this.items].map(([productId, quantity]) => ({ productId, quantity }));
  }
}
