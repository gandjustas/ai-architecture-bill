import { ConflictError, ValidationError } from '../../../shared/errors.js';
import { assertValidQuantity } from '../domain/order.js';
import type { CartItem } from '../domain/cart.js';
import type { CartsRepository } from '../ports/cartRepository.js';
import type { StockService } from '../../catalog/ports/productRepository.js';

export interface ManageCartDeps {
  carts: CartsRepository;
  stock: StockService;
}

export class GetCart {
  constructor(private readonly deps: ManageCartDeps) {}

  async execute(userId: string): Promise<CartItem[]> {
    return this.deps.carts.get(userId);
  }
}

export class AddCartItem {
  constructor(private readonly deps: ManageCartDeps) {}

  async execute(userId: string, productId: unknown, quantity: unknown): Promise<CartItem[]> {
    if (typeof productId !== 'string' || productId.length === 0) {
      throw new ValidationError('productId is required');
    }
    assertValidQuantity(quantity);

    // Fail fast at cart time; the atomic re-check happens at order placement.
    const stock = await this.deps.stock.getStock(productId);
    if (stock === null) {
      throw new ValidationError('product not found');
    }
    const current = await this.deps.carts.get(userId);
    const existing = current.find((i) => i.productId === productId);
    const resulting = (existing?.quantity ?? 0) + quantity;
    if (resulting > stock) {
      throw new ConflictError(`only ${stock} unit(s) of this product available`);
    }

    await this.deps.carts.add(userId, productId, quantity);
    return this.deps.carts.get(userId);
  }
}

export class RemoveCartItem {
  constructor(private readonly deps: ManageCartDeps) {}

  async execute(userId: string, productId: string): Promise<CartItem[]> {
    await this.deps.carts.remove(userId, productId);
    return this.deps.carts.get(userId);
  }
}
