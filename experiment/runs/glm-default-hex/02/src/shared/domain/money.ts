/**
 * Money is always an integer amount of kopecks (1 RUB = 100 kopecks).
 * Floating point never touches prices.
 */

export type Kopecks = number;

export function isKopecks(value: unknown): value is Kopecks {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

export function assertKopecks(value: unknown, field: string): asserts value is Kopecks {
  if (!isKopecks(value)) {
    throw new ValidationError(
      `"${field}" must be a non-negative integer amount of kopecks`,
      { field, value },
    );
  }
}
