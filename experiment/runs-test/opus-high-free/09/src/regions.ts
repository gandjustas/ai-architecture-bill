import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError } from './errors';

/**
 * Regions are a reference table (`regions`), keyed by ISO 3166-2 codes such as RU-MOW.
 * A user has a region (staff see and handle orders of their region only); an order has a
 * delivery region, taken from the delivery address entered at checkout.
 */
export interface Region {
  code: string;
  name: string;
}

export const regionCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/, 'Region must be an ISO 3166-2 code, e.g. RU-MOW');

/** Delivery address as the customer enters it at checkout. */
export const deliveryAddressSchema = z.object({
  region: regionCodeSchema,
  city: z.string().trim().min(1).max(100),
  street: z.string().trim().min(1).max(200),
  house: z.string().trim().min(1).max(20),
  apartment: z.string().trim().min(1).max(20).optional(),
  postalCode: z
    .string()
    .trim()
    .regex(/^[0-9A-Za-z -]{3,10}$/, 'Invalid postal code')
    .optional(),
});
export type DeliveryAddress = z.infer<typeof deliveryAddressSchema>;

export class UnknownRegionError extends HttpError {
  constructor(region: string) {
    super(422, 'unknown_region', `Unknown region ${region}`, { region });
  }
}

export async function listRegions(db: Pool | PoolClient): Promise<Region[]> {
  const { rows } = await db.query<Region>('SELECT code, name FROM regions ORDER BY code');
  return rows;
}

/** Throws 422 unknown_region unless the region is in the reference table. */
export async function assertRegionExists(db: Pool | PoolClient, region: string): Promise<void> {
  const { rowCount } = await db.query('SELECT 1 FROM regions WHERE code = $1', [region]);
  if (!rowCount) throw new UnknownRegionError(region);
}
