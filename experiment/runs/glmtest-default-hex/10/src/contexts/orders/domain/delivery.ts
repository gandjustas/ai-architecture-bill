import { ValidationError } from '../../../shared/errors';
import { Region, validateRegion } from '../../../shared/regions';

export interface DeliveryAddress {
  region: Region;
  address: string;
}

/**
 * The delivery address is entered by the buyer at checkout. Its region
 * becomes the order's delivery region and drives regional access scoping.
 */
export function validateDeliveryAddress(raw: unknown): DeliveryAddress {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ValidationError('deliveryAddress must be an object with region and address');
  }
  const record = raw as Record<string, unknown>;
  const region = validateRegion(record.region);
  const address = record.address;
  if (typeof address !== 'string' || address.trim().length === 0 || address.trim().length > 500) {
    throw new ValidationError(
      'deliveryAddress.address must be a non-empty string of at most 500 characters',
    );
  }
  return { region, address: address.trim() };
}
