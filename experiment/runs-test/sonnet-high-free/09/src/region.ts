import { badRequest } from './errors.js';
import { asObject, requireString } from './validation.js';

/**
 * Regions are compared case-insensitively and ignoring extra whitespace, so they are stored in a
 * canonical form: trimmed, inner whitespace collapsed, lower-case.
 */
export function normalizeRegion(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** A region value from a request: 1..100 characters after normalization. */
export function parseRegion(value: unknown, field = 'region'): string {
  if (typeof value !== 'string') throw badRequest(`Field "${field}" must be a string`);
  const region = normalizeRegion(value);
  if (region.length < 1) throw badRequest(`Field "${field}" is too short`);
  if (region.length > 100) throw badRequest(`Field "${field}" is too long`);
  return region;
}

export interface ShippingAddress {
  region: string;
  city: string;
  street: string;
  postalCode?: string;
}

/** The delivery address entered at checkout; its region decides which staff can see the order. */
export function parseShippingAddress(raw: unknown): { address: ShippingAddress; region: string } {
  if (raw === undefined || raw === null) throw badRequest('Field "shippingAddress" is required');
  const obj = asObject(raw);
  const region = parseRegion(obj.region, 'shippingAddress.region');
  const address: ShippingAddress = {
    region: requireString(obj, 'region', { max: 100 }),
    city: requireString(obj, 'city', { max: 100 }),
    street: requireString(obj, 'street', { max: 200 }),
  };
  if (obj.postalCode !== undefined) address.postalCode = requireString(obj, 'postalCode', { max: 20 });
  return { address, region };
}
