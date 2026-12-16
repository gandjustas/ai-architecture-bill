import { HttpError } from './http';

export interface DeliveryAddress {
  region: string;
  line1: string;
}

export function parseRegion(input: unknown): string {
  const region = typeof input === 'string' ? input.trim().replace(/\s+/gu, ' ').toLowerCase().normalize('NFC') : '';
  if (!region || region.includes('\0') || [...region].length > 100) {
    throw new HttpError(400, 'region must contain between 1 and 100 characters');
  }
  return region;
}

export function parseDeliveryAddress(input: unknown): DeliveryAddress {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'deliveryAddress is required');
  }
  const address = input as Record<string, unknown>;
  const region = parseRegion(address.region);
  const line1 = typeof address.line1 === 'string' ? address.line1.trim() : '';
  if (!line1 || line1.includes('\0') || [...line1].length > 500) {
    throw new HttpError(400, 'deliveryAddress.line1 must contain between 1 and 500 characters');
  }
  return { region, line1 };
}
