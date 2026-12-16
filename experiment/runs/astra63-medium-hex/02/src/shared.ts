export class Failure extends Error {
  constructor(readonly kind: 'invalid' | 'unauthorized' | 'forbidden' | 'missing' | 'conflict' | 'declined',
              message: string) {
    super(message);
  }
}

export function positive(value: unknown, max = 2147483647): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max)
    throw new Failure('invalid', 'Ожидается целое число от 1 до ' + max);
  return value;
}
