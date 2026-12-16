export type ErrorKind = 'validation' | 'not_found' | 'conflict' | 'unauthorized' | 'forbidden' | 'payment_failed';

export class AppError extends Error {
  constructor(public readonly kind: ErrorKind, message: string, public readonly code: string = kind) {
    super(message);
  }
}
export const validation = (m: string, code = 'validation') => new AppError('validation', m, code);
export const notFound = (m: string) => new AppError('not_found', m);
export const conflict = (m: string, code = 'conflict') => new AppError('conflict', m, code);
export const unauthorized = (m = 'Authentication required') => new AppError('unauthorized', m);
export const forbidden = (m = 'Forbidden') => new AppError('forbidden', m);
export const paymentFailed = (m: string) => new AppError('payment_failed', m, 'payment_declined');

export function requirePositiveInt(value: unknown, field: string, max = 1_000_000_000): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > max) {
    throw validation(`${field} must be a positive integer`);
  }
  return value;
}
