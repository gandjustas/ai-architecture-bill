import { Region } from '../../../shared/domain/region';
import { ValidationError } from '../../../shared/domain/errors';

/**
 * Value object: the delivery address the buyer enters at checkout. The
 * delivery REGION is a part of the address and drives regional staff rights
 * (managers/admins see, cancel and pack orders of their region; support sees
 * payments for their region).
 */
export class DeliveryAddress {
  private constructor(
    public readonly region: Region,
    public readonly details: string,
  ) {}

  static create(input: { region: string; details: string }): DeliveryAddress {
    const region = Region.create(input.region);
    const details = typeof input.details === 'string' ? input.details.trim() : '';
    if (details.length === 0) {
      throw new ValidationError('Delivery address details are required');
    }
    if (details.length > 500) {
      throw new ValidationError('Delivery address must be at most 500 characters long');
    }
    return new DeliveryAddress(region, details);
  }

  /** Rebuilds from persisted data (trusted source). */
  static rehydrate(region: string, details: string): DeliveryAddress {
    return new DeliveryAddress(Region.rehydrate(region), details);
  }
}
