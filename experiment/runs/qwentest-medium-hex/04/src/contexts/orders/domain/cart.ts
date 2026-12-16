import { ValidationError } from '../../../shared/errors';

export interface CartItem {
  productId: string;
  quantity: number;
}

export function assertValidQuantity(quantity: unknown): asserts quantity is number {
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
    throw new ValidationError('quantity must be a positive integer');
  }
}
