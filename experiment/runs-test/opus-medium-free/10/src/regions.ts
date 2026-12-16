import { badRequest } from './errors';

/**
 * Regions are short codes (e.g. "MOW", "SPB", "EKB"). Staff see and act on orders
 * whose shipping region equals their own region; staff without a region see none.
 */
const REGION_RE = /^[A-Z0-9-]{2,16}$/;

/** Validates and normalizes a region code (case-insensitive, surrounding spaces ignored). */
export function parseRegion(v: unknown, field = 'region'): string {
  if (typeof v !== 'string') throw badRequest(`${field} must be a string`);
  const code = v.trim().toUpperCase();
  if (!REGION_RE.test(code)) throw badRequest(`${field} must be a region code of 2-16 letters, digits or dashes`);
  return code;
}

export interface ShippingAddress {
  region: string;
  city: string;
  line1: string;
  postalCode: string | null;
}

function text(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || v.trim().length === 0) throw badRequest(`${field} is required`);
  const s = v.trim();
  if (s.length > max) throw badRequest(`${field} is too long`);
  return s;
}

/** Validates the shipping address the buyer enters at checkout. Its region becomes the order's region. */
export function parseShippingAddress(v: unknown): ShippingAddress {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw badRequest('shippingAddress is required');
  const a = v as Record<string, unknown>;
  return {
    region: parseRegion(a.region, 'shippingAddress.region'),
    city: text(a.city, 'shippingAddress.city', 100),
    line1: text(a.line1, 'shippingAddress.line1', 300),
    postalCode: a.postalCode === undefined || a.postalCode === null ? null : text(a.postalCode, 'shippingAddress.postalCode', 20),
  };
}
