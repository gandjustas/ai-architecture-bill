/**
 * Product entity of the "catalog" bounded context.
 * Prices are stored in minor units (kopecks/cents) together with the currency.
 */
import { Currency } from '../shared/currency';

export interface Product {
  id: string;
  name: string;
  priceCents: number;
  currency: Currency;
  stock: number;
  createdAt: Date;
}