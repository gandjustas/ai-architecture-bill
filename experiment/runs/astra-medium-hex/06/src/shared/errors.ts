export type Problem = 'invalid' | 'unauthorized' | 'forbidden' | 'missing' | 'conflict' | 'declined';
export class Failure extends Error {
  constructor(readonly kind: Problem, message: string) { super(message); }
}
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    throw new Failure('invalid', 'Некорректный UUID');
  return value.toLowerCase();
}
