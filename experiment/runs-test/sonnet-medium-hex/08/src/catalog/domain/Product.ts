import { validation } from '../../shared/domain/errors';
import { Currency, parseCurrency } from '../../shared/domain/currency';

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  currency: Currency;
  stock: number;
  createdAt: Date;
}

export interface ProductDraft { name: string; priceCents: number; currency: Currency; stock: number }

export function validateDraft(input: any, partial = false): Partial<ProductDraft> {
  const out: Partial<ProductDraft> = {};
  if (!partial || input?.name !== undefined) {
    if (typeof input?.name !== 'string' || !input.name.trim() || input.name.length > 200) throw validation('name is required (max 200 chars)');
    out.name = input.name.trim();
  }
  if (!partial || input?.priceCents !== undefined) {
    const p = input?.priceCents;
    if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 1_000_000_000) throw validation('priceCents must be a non-negative integer (kopecks)');
    out.priceCents = p;
  }
  if (input?.currency !== undefined) out.currency = parseCurrency(input.currency);
  else if (!partial) out.currency = 'RUB';
  if (!partial || input?.stock !== undefined) {
    const s = input?.stock;
    if (typeof s !== 'number' || !Number.isInteger(s) || s < 0 || s > 1_000_000_000) throw validation('stock must be a non-negative integer');
    out.stock = s;
  }
  return out;
}
