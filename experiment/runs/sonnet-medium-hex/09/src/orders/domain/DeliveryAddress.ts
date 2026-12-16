import { ValidationError } from '../../shared/domain/errors';
import { normalizeRegion } from '../../shared/domain/region';

export interface DeliveryAddressInput { region: string; city: string; street: string; house: string; }

/** Адрес доставки; region (нормализованный) определяет, какой персонал видит заказ. */
export type DeliveryAddress = Readonly<DeliveryAddressInput>;

export function createDeliveryAddress(input: DeliveryAddressInput): DeliveryAddress {
  const need = (v: string, name: string) => {
    if (!v || !v.trim()) throw new ValidationError(`Адрес доставки: поле ${name} обязательно`);
    return v.trim();
  };
  return {
    region: normalizeRegion(need(input.region, 'region')),
    city: need(input.city, 'city'), street: need(input.street, 'street'), house: need(input.house, 'house'),
  };
}
