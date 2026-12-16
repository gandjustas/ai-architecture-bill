import { assertNonBlank } from '../../shared/kernel/guards';
import { Region, normalizeRegion } from '../../shared/kernel/region';

/** Адрес доставки, который покупатель указывает при оформлении заказа. Неизменяем. */
export interface DeliveryAddress {
  /**
   * Регион доставки (нормализованный). Он же - регион заказа: по нему определяется,
   * какие сотрудники видят заказ и могут им управлять.
   */
  readonly region: Region;
  readonly city: string;
  readonly street: string;
  readonly building: string;
  readonly apartment: string | null;
  readonly postalCode: string | null;
}

/** Адрес в том виде, в каком он приходит от покупателя (до проверки). */
export interface DeliveryAddressInput {
  region: string;
  city: string;
  street: string;
  building: string;
  apartment?: string | null;
  postalCode?: string | null;
}

function optionalField(value: string | null | undefined, field: string, maxLength: number): string | null {
  if (value === undefined || value === null || value.trim() === '') return null;
  return assertNonBlank(value, field, maxLength);
}

/** Проверяет и нормализует адрес: регион, город, улица и дом обязательны. */
export function createDeliveryAddress(input: DeliveryAddressInput): DeliveryAddress {
  return {
    region: normalizeRegion(input.region, 'deliveryAddress.region'),
    city: assertNonBlank(input.city, 'deliveryAddress.city', 100),
    street: assertNonBlank(input.street, 'deliveryAddress.street', 200),
    building: assertNonBlank(input.building, 'deliveryAddress.building', 20),
    apartment: optionalField(input.apartment, 'deliveryAddress.apartment', 20),
    postalCode: optionalField(input.postalCode, 'deliveryAddress.postalCode', 20),
  };
}
