export class Failure extends Error {
  constructor(readonly code: 'invalid' | 'unauthorized' | 'forbidden' | 'missing' | 'conflict' | 'declined', message: string) {
    super(message)
  }
}

export function stringField(value: unknown, name: string, max = 256): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new Failure('invalid', 'Invalid ' + name)
  return value
}

export function regionName(value: unknown): string {
  return stringField(value, 'region', 128).trim().normalize('NFC').toLowerCase()
}

export function integer(value: unknown, name: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > 2147483647)
    throw new Failure('invalid', 'Invalid ' + name)
  return value
}

export function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    throw new Failure('invalid', 'Invalid identifier')
  return value.toLowerCase()
}
