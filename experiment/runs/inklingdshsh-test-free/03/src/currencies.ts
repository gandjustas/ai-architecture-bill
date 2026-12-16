export const SUPPORTED_CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof SUPPORTED_CURRENCIES)[number];
export const DEFAULT_CURRENCY = 'RUB';
