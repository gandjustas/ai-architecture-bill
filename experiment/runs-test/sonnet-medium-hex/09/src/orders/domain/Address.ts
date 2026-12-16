import { parseRegion } from '../../shared/domain/region';
import { validation } from '../../shared/domain/errors';

export interface DeliveryAddress {
  region: string;
  city: string;
  street: string;
  building: string | null;
  postalCode: string | null;
  recipient: string | null;
}

function required(v: unknown, field: string): string {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > 200) throw validation(`address.${field} is required`, 'invalid_address');
  return v.trim();
}
function optional(v: unknown, field: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length > 200) throw validation(`address.${field} is invalid`, 'invalid_address');
  return v.trim();
}

/** The delivery region of an order is the region of its delivery address. */
export function parseDeliveryAddress(input: any): DeliveryAddress {
  if (!input || typeof input !== 'object') throw validation('delivery address is required', 'invalid_address');
  let region: string;
  try {
    region = parseRegion(input.region, 'address.region');
  } catch {
    throw validation('address.region is required', 'invalid_address');
  }
  return {
    region, city: required(input.city, 'city'), street: required(input.street, 'street'),
    building: optional(input.building, 'building'), postalCode: optional(input.postalCode, 'postalCode'),
    recipient: optional(input.recipient, 'recipient')
  };
}
