import { Failure } from './domain'

export type Currency = 'RUB' | 'USD' | 'EUR'
export interface Money { minorUnits: number; currency: Currency }

export function currencyCode(value: unknown = 'RUB'): Currency {
  if (value === 'RUB' || value === 'USD' || value === 'EUR') return value
  throw new Failure('invalid', 'Unsupported currency')
}

export function decimalAmount({minorUnits}: Money): string {
  const digits = String(minorUnits).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}
