import { validationError } from '../../shared/kernel/errors';
import { normalizeRegion } from '../../shared/kernel/region';
import { requireText } from '../../shared/kernel/validation';

/** Where the customer wants the order delivered; its region decides which staff see the order. */
export interface DeliveryAddress {
  /** Normalized region name. */
  readonly region: string;
  readonly city: string;
  readonly street: string;
}

/** Reads the delivery address given at checkout: { region, city, street }, all required. */
export function parseDeliveryAddress(raw: unknown): DeliveryAddress {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw validationError('invalid_delivery_address', 'deliveryAddress { region, city, street } is required');
  }
  const address = raw as Record<string, unknown>;
  return {
    region: normalizeRegion(address.region),
    city: requireText(address.city, 'city', 100),
    street: requireText(address.street, 'street', 200),
  };
}
