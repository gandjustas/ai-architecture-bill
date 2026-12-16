import { validation } from '../../shared/domain/errors';
import { parseRegion, Region } from '../../shared/domain/region';

/** Delivery address entered by the customer at checkout; its region scopes staff access. */
export interface DeliveryAddress {
  region: Region;
  city: string;
  street: string;
  postalCode: string | null;
}

function text(value: unknown, field: string, max = 200): string {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s) throw validation(`deliveryAddress.${field} is required`);
  if (s.length > max) throw validation(`deliveryAddress.${field} must be at most ${max} characters`);
  return s;
}

export function parseDeliveryAddress(value: unknown): DeliveryAddress {
  if (!value || typeof value !== 'object') throw validation('deliveryAddress is required');
  const v = value as Record<string, unknown>;
  return {
    region: parseRegion(v.region, 'deliveryAddress.region'),
    city: text(v.city, 'city'),
    street: text(v.street, 'street'),
    postalCode: v.postalCode === undefined || v.postalCode === null || v.postalCode === '' ? null : text(v.postalCode, 'postalCode', 20),
  };
}
