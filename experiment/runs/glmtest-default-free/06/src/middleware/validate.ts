import type { ZodTypeAny, z } from 'zod';
import { HttpError } from '../errors';

/** Validates `data` against a zod schema or throws a 400 HttpError. */
export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join('.');
    const message = path ? `${path}: ${issue.message}` : (issue?.message ?? 'Invalid request');
    throw new HttpError(400, message, result.error.issues);
  }
  return result.data;
}

/** Parses a route parameter as a positive integer id or throws a 400 HttpError. */
export function parseId(raw: unknown, name = 'id'): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new HttpError(400, `${name} must be a positive integer`);
  }
  return value;
}
