import { z } from 'zod';
import { Queryable } from './db';
import { AppError } from './errors';

/**
 * Delivery regions, identified by ISO 3166-2 codes (e.g. RU-MOW). The list lives in the
 * `regions` table (seeded by db/schema.sql). An order's region comes from its delivery
 * address; staff users belong to one region and work only with its orders.
 */

export interface Region {
  code: string;
  name: string;
}

export const regionCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}-[A-Z0-9]{1,3}$/, 'Region must be an ISO 3166-2 code such as RU-MOW');

export async function listRegions(db: Queryable): Promise<Region[]> {
  const { rows } = await db.query<Region>('SELECT code, name FROM regions ORDER BY code');
  return rows;
}

/** 422 for a well-formed but unknown region code. */
export async function assertRegionExists(db: Queryable, code: string): Promise<void> {
  const { rows } = await db.query('SELECT 1 FROM regions WHERE code = $1', [code]);
  if (!rows[0]) throw new AppError(422, 'unknown_region', `Unknown region ${code}`, { region: code });
}
