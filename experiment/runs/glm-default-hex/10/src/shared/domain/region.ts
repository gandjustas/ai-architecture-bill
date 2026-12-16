import { ValidationError } from './errors';

/**
 * Value object: region code, normalized to lowercase. Users live in a region,
 * orders carry a delivery region; regional staff (manager/support/admin) work
 * only within their own region. Codes are latin/digits with "-" and "_",
 * e.g. "moscow", "spb", "siberia".
 */
export class Region {
  private constructor(public readonly value: string) {}

  static create(raw: string): Region {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      throw new ValidationError('Region is required');
    }
    const value = raw.trim().toLowerCase();
    if (value.length > 100) {
      throw new ValidationError('Region must be at most 100 characters long');
    }
    if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u.test(value)) {
      throw new ValidationError('Region must contain only letters, digits, "-" and "_"');
    }
    return new Region(value);
  }

  /** Rebuilds a Region from persisted/token data (trusted source). */
  static rehydrate(value: string): Region {
    return new Region(value);
  }
}
