import { badRequest } from './errors.js';

export function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw badRequest('Request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

export function requireString(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number } = {},
): string {
  const v = obj[field];
  if (typeof v !== 'string') throw badRequest(`Field "${field}" must be a string`);
  const s = v.trim();
  if (s.length < (opts.min ?? 1)) throw badRequest(`Field "${field}" is too short`);
  if (s.length > (opts.max ?? 1000)) throw badRequest(`Field "${field}" is too long`);
  return s;
}

/** Integer in [min, max]; rejects floats, strings, NaN. */
export function requireInt(
  obj: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): number {
  const v = obj[field];
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) {
    throw badRequest(`Field "${field}" must be an integer`);
  }
  if (v < min || v > max) throw badRequest(`Field "${field}" must be between ${min} and ${max}`);
  return v;
}

export function parseId(raw: unknown, name = 'id'): number {
  if (typeof raw !== 'string' || !/^\d{1,9}$/.test(raw)) {
    throw badRequest(`Invalid ${name}`);
  }
  const n = Number(raw);
  if (n < 1) throw badRequest(`Invalid ${name}`);
  return n;
}

export const MAX_PRICE_KOPECKS = 10_000_000_000; // 100 million rubles
export const MAX_STOCK = 1_000_000;
export const MAX_QTY_PER_LINE = 1000;
