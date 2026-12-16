import { badRequest } from '../errors';

/**
 * Normalizes a region name: trims, lowercases, collapses whitespace,
 * rejects empty / over-long values. Regions are free-text labels used to
 * scope order visibility (ops teams only see their own region).
 */
export function normalizeRegion(value: unknown, field = 'region'): string {
  if (typeof value !== 'string') throw badRequest(`${field} is required`);
  const normalized = value.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) throw badRequest(`${field} is required`);
  if (normalized.length > 60) throw badRequest(`${field} must be at most 60 characters`);
  return normalized;
}

export interface NormalizedDeliveryAddress {
  /** full human-readable address (street line, plus city when given) */
  address: string;
  /** normalized region — the order is scoped to this region */
  region: string;
}

/**
 * Validates and normalizes the delivery address required at checkout.
 * Input: `{ line: string, region: string, city?: string }`.
 * The order's `delivery_region` is taken from that address.
 */
export function normalizeDeliveryAddress(input: unknown): NormalizedDeliveryAddress {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw badRequest('delivery_address is required (an object: { line, region, city? })');
  }
  const { line, city, region } = input as Record<string, unknown>;

  if (typeof line !== 'string' || !line.trim()) {
    throw badRequest('delivery_address.line is required');
  }
  const trimmedLine = line.trim();
  if (trimmedLine.length > 300) {
    throw badRequest('delivery_address.line must be at most 300 characters');
  }

  let trimmedCity: string | null = null;
  if (city !== undefined && city !== null) {
    if (typeof city !== 'string' || !city.trim()) {
      throw badRequest('delivery_address.city must be a non-empty string when provided');
    }
    trimmedCity = city.trim();
    if (trimmedCity.length > 100) {
      throw badRequest('delivery_address.city must be at most 100 characters');
    }
  }

  const normalizedRegion = normalizeRegion(region, 'delivery_address.region');

  const address = trimmedCity ? `${trimmedLine}, ${trimmedCity}` : trimmedLine;
  return { address, region: normalizedRegion };
}
