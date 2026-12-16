import { ValidationError } from '../../../shared/errors';
import { Currency, validateCurrency } from '../../../shared/money';

export interface Product {
  id: string;
  title: string;
  /** Price in minor units of the product's currency. */
  priceMinorUnits: number;
  currency: Currency;
  stock: number;
}

export interface ProductDraft {
  title: string;
  priceMinorUnits: number;
  currency: Currency;
  stock: number;
}

export interface ProductPatch {
  title?: string;
  priceMinorUnits?: number;
  currency?: Currency;
  stock?: number;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new ValidationError(`${field} must be a non-negative integer`);
  }
  return value;
}

export function validateProductDraft(raw: {
  title?: unknown;
  priceMinorUnits?: unknown;
  currency?: unknown;
  stock?: unknown;
}): ProductDraft {
  const title = raw.title;
  if (typeof title !== 'string' || title.trim().length === 0 || title.trim().length > 200) {
    throw new ValidationError('title must be a non-empty string of at most 200 characters');
  }
  return {
    title: title.trim(),
    priceMinorUnits: requireNonNegativeInteger(raw.priceMinorUnits, 'priceMinorUnits'),
    currency: validateCurrency(raw.currency),
    stock: requireNonNegativeInteger(raw.stock, 'stock'),
  };
}

export function validateProductPatch(raw: Record<string, unknown>): ProductPatch {
  const patch: ProductPatch = {};
  if (raw.title !== undefined) {
    const title = raw.title;
    if (typeof title !== 'string' || title.trim().length === 0 || title.trim().length > 200) {
      throw new ValidationError('title must be a non-empty string of at most 200 characters');
    }
    patch.title = title.trim();
  }
  if (raw.priceMinorUnits !== undefined) {
    patch.priceMinorUnits = requireNonNegativeInteger(raw.priceMinorUnits, 'priceMinorUnits');
  }
  if (raw.currency !== undefined) {
    patch.currency = validateCurrency(raw.currency);
  }
  if (raw.stock !== undefined) {
    patch.stock = requireNonNegativeInteger(raw.stock, 'stock');
  }
  return patch;
}
