import { z } from 'zod';

/**
 * Поддерживаемые валюты. У всех трёх два знака после запятой, поэтому суммы хранятся в
 * минорных единицах (копейки для RUB, центы для USD и EUR). Поля API и БД `*Kopecks` / `*_kopecks`
 * сохранены для обратной совместимости и означают именно «минорные единицы валюты».
 */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const DEFAULT_CURRENCY: Currency = 'RUB';

export const currencySchema = z.enum(CURRENCIES);

/** 123456 -> "1234.56 USD" (целочисленная арифметика, без float). */
export function formatMoney(minorUnits: number, currency: Currency): string {
  const major = Math.floor(minorUnits / 100);
  const minor = String(minorUnits % 100).padStart(2, '0');
  return `${major}.${minor} ${currency}`;
}
