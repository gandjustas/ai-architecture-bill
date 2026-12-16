import { ValidationError } from '../../shared/domain/errors';
import { requireNonBlank } from '../../shared/domain/Guard';
import { parseRegion, type Region } from '../../shared/domain/Region';

export interface DeliveryAddressData {
  /** Регион доставки (код ISO 3166-2, например RU-MOW); определяет, какие сотрудники видят заказ. */
  readonly region: Region;
  readonly city: string;
  /** Улица, дом, квартира. */
  readonly line: string;
  readonly postalCode: string | null;
}

const POSTAL_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{1,14}$/;

/**
 * Адрес доставки, который покупатель указывает при оформлении заказа.
 * Регион заказа берётся из адреса и после оформления не меняется.
 */
export class DeliveryAddress {
  private constructor(
    readonly region: Region,
    readonly city: string,
    readonly line: string,
    readonly postalCode: string | null,
  ) {}

  static create(input: { region: string; city: string; line: string; postalCode?: string | null }): DeliveryAddress {
    const postal = input.postalCode?.trim() || null;
    if (postal !== null && !POSTAL_CODE_RE.test(postal)) {
      throw new ValidationError('deliveryAddress.postalCode is invalid', 'INVALID_DELIVERY_ADDRESS');
    }
    return new DeliveryAddress(
      parseRegion(input.region, 'deliveryAddress.region'),
      requireNonBlank(input.city, 'deliveryAddress.city', 100),
      requireNonBlank(input.line, 'deliveryAddress.line', 300),
      postal,
    );
  }

  toData(): DeliveryAddressData {
    return { region: this.region, city: this.city, line: this.line, postalCode: this.postalCode };
  }
}
