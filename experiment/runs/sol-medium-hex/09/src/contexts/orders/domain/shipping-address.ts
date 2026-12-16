import { AppError } from '../../../shared/errors.js';
import { parseRegion } from '../../../shared/region.js';

export interface ShippingAddress {
  region: string;
  addressLine: string;
}

export function parseShippingAddress(input: unknown): ShippingAddress {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new AppError('INVALID_INPUT', 'Provide a shipping address with a region and an address line');
  }
  const { region, addressLine: rawLine } = input as Record<string, unknown>;
  const addressLine = typeof rawLine === 'string' ? rawLine.trim() : '';
  if (addressLine.length === 0 || addressLine.includes('\0')) {
    throw new AppError('INVALID_INPUT', 'Provide a non-empty shipping address line');
  }
  return { region: parseRegion(region), addressLine };
}
