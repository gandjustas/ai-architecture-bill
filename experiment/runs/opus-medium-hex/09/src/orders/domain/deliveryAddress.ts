import { ValidationError } from '../../shared/domain/errors';
import { parseRegion, Region } from '../../shared/domain/region';

/**
 * Адрес доставки — value object. Покупатель указывает его при оформлении заказа;
 * регион из адреса становится регионом доставки заказа и определяет, какие сотрудники
 * видят заказ и его платежи.
 */
export interface DeliveryAddress {
  readonly region: Region;
  readonly city: string;
  readonly street: string;
  readonly postalCode: string | null;
}

export interface DeliveryAddressInput {
  region: unknown;
  city: unknown;
  street: unknown;
  postalCode?: unknown;
}

function requiredText(value: unknown, field: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length === 0 || text.length > max) {
    throw new ValidationError(
      `Поле адреса «${field}» обязательно (до ${max} символов)`,
      'INVALID_DELIVERY_ADDRESS',
    );
  }
  return text;
}

export function createDeliveryAddress(input: DeliveryAddressInput): DeliveryAddress {
  const postal = input.postalCode === undefined || input.postalCode === null ? '' : input.postalCode;
  const postalCode = typeof postal === 'string' ? postal.trim() : '';
  if (typeof postal !== 'string' || postalCode.length > 20) {
    throw new ValidationError('Поле адреса «postalCode» — строка до 20 символов', 'INVALID_DELIVERY_ADDRESS');
  }
  return {
    region: parseRegion(input.region, 'deliveryAddress.region'),
    city: requiredText(input.city, 'city', 100),
    street: requiredText(input.street, 'street', 300),
    postalCode: postalCode.length > 0 ? postalCode : null,
  };
}
