import { validationError } from '../../shared/kernel/errors';

/** Units of one order line that are given back. */
export interface ItemReturn {
  readonly productId: string;
  readonly quantity: number;
}

export const MAX_RETURN_LINES = 200;

/** Reads the items of a refund request: a non-empty list of { productId, quantity }. */
export function parseItemReturns(raw: unknown): ItemReturn[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RETURN_LINES) {
    throw validationError('invalid_items', `items must be a list of 1-${MAX_RETURN_LINES} { productId, quantity }`);
  }
  return raw.map((entry: unknown) => {
    const line = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
    if (typeof line.productId !== 'string' || line.productId === '') {
      throw validationError('invalid_items', 'every item needs a productId');
    }
    const quantity = line.quantity;
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1) {
      throw validationError('invalid_quantity', 'quantity must be a positive integer');
    }
    return { productId: line.productId, quantity };
  });
}
