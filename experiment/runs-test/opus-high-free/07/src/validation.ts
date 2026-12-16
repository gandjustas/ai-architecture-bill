import { z } from 'zod';
import { badRequest } from './errors';

const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export function parseId(value: unknown, name = 'id'): number {
  const r = idSchema.safeParse(value);
  if (!r.success) throw badRequest(`Invalid ${name}`);
  return r.data;
}

