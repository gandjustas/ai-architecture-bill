import { z } from 'zod';

export const MAX_INT = 2147483647;

export const idParam = z.coerce.number().int().positive().max(MAX_INT);

export const pagination = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
