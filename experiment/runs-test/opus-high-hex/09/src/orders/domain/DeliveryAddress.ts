import { ValidationError } from '../../shared/domain/errors';
import { parseRegion, type Region } from '../../shared/domain/region';

/** Адрес доставки, который покупатель указывает при оформлении. Регион заказа берётся из него. */
export interface DeliveryAddress {
  readonly region: Region;
  readonly city: string;
  readonly street: string;
  readonly postalCode: string | null;
}

export interface DeliveryAddressInput {
  readonly region: string;
  readonly city: string;
  readonly street: string;
  readonly postalCode?: string | null;
}

function text(value: string, field: string, max: number): string {
  const normalized = value.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0 || normalized.length > max) {
    throw new ValidationError('invalid_delivery_address', `deliveryAddress.${field} must be 1..${max} characters long`, {
      field: `deliveryAddress.${field}`,
    });
  }
  return normalized;
}

export function parseDeliveryAddress(input: DeliveryAddressInput): DeliveryAddress {
  const postal = input.postalCode?.trim();
  return {
    region: parseRegion(input.region, 'deliveryAddress.region'),
    city: text(input.city, 'city', 100),
    street: text(input.street, 'street', 300),
    postalCode: postal ? text(postal, 'postalCode', 20) : null,
  };
}
