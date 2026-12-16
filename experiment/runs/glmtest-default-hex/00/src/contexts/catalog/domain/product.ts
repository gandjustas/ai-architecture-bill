import { ValidationError } from '../../../shared/errors';

export interface Product {
  id: string;
  title: string;
  priceKopecks: number;
  stock: number;
}

export interface ProductDraft {
  title: string;
  priceKopecks: number;
  stock: number;
}

export interface ProductPatch {
  title?: string;
  priceKopecks?: number;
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
  priceKopecks?: unknown;
  stock?: unknown;
}): ProductDraft {
  const title = raw.title;
  if (typeof title !== 'string' || title.trim().length === 0 || title.trim().length > 200) {
    throw new ValidationError('title must be a non-empty string of at most 200 characters');
  }
  return {
    title: title.trim(),
    priceKopecks: requireNonNegativeInteger(raw.priceKopecks, 'priceKopecks'),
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
  if (raw.priceKopecks !== undefined) {
    patch.priceKopecks = requireNonNegativeInteger(raw.priceKopecks, 'priceKopecks');
  }
  if (raw.stock !== undefined) {
    patch.stock = requireNonNegativeInteger(raw.stock, 'stock');
  }
  return patch;
}
