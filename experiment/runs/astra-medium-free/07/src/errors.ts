export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function positiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 2147483647) {
    throw new HttpError(400, 'Ожидается положительное целое число в диапазоне integer');
  }
  return value;
}

export function pathId(value: unknown) {
  return positiveInt(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : undefined);
}
