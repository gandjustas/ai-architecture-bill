import { ValidationError } from '../shared/errors';

export interface CartItem {
  readonly id: string;
  readonly userId: string;
  readonly productId: string;
  readonly quantity: number;
}

export function createCartItem(input: { id: string; userId: string; productId: string; quantity: number }): CartItem {
  if (!input.id) throw new ValidationError('Cart item id is required');
  if (!input.userId) throw new ValidationError('Cart item userId is required');
  if (!input.productId) throw new ValidationError('Cart item productId is required');
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
    throw new ValidationError('Cart item quantity must be a positive integer');
  }
  return { id: input.id, userId: input.userId, productId: input.productId, quantity: input.quantity };
}
