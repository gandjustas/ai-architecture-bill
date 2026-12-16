import { Request } from 'express';
import { ValidationError } from '../../domain/errors';
import { CURRENCIES, Currency, isCurrency } from '../../domain/money';

type Body = Record<string, unknown>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ensureString(
  field: string,
  raw: unknown,
  required: boolean,
  min?: number,
  max?: number,
): string | undefined {
  if (raw === undefined || raw === null || raw === '') {
    if (required) {
      throw new ValidationError(`Field "${field}" is required`);
    }
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new ValidationError(`Field "${field}" must be a string`);
  }
  const value = raw.trim();
  if (min !== undefined && value.length < min) {
    throw new ValidationError(`Field "${field}" must be at least ${min} character(s) long`);
  }
  if (max !== undefined && value.length > max) {
    throw new ValidationError(`Field "${field}" must be at most ${max} character(s) long`);
  }
  return value;
}

export function requireString(
  source: Body,
  field: string,
  opts: { min?: number; max?: number } = {},
): string {
  return ensureString(field, source?.[field], true, opts.min, opts.max) as string;
}

export function optionalString(
  source: Body,
  field: string,
  opts: { min?: number; max?: number } = {},
): string | undefined {
  return ensureString(field, source?.[field], false, opts.min, opts.max);
}

export function requireInt(
  source: Body,
  field: string,
  opts: { min?: number; max?: number } = {},
): number {
  const raw = source?.[field];
  if (raw === undefined || raw === null) {
    throw new ValidationError(`Field "${field}" is required`);
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new ValidationError(`Field "${field}" must be an integer`);
  }
  if (opts.min !== undefined && raw < opts.min) {
    throw new ValidationError(`Field "${field}" must be >= ${opts.min}`);
  }
  if (opts.max !== undefined && raw > opts.max) {
    throw new ValidationError(`Field "${field}" must be <= ${opts.max}`);
  }
  return raw;
}

export function requireUuid(source: Body, field: string): string {
  const raw = source?.[field];
  if (typeof raw !== 'string' || !UUID_PATTERN.test(raw)) {
    throw new ValidationError(`Field "${field}" must be a valid UUID`);
  }
  return raw;
}

export function requireCurrency(source: Body, field = 'currency'): Currency {
  const raw = source?.[field];
  if (!isCurrency(raw)) {
    throw new ValidationError(`Field "${field}" must be one of: ${CURRENCIES.join(', ')}`);
  }
  return raw;
}

export function optionalInt(
  source: Body,
  field: string,
  opts: { min?: number; max?: number } = {},
): number | undefined {
  const raw = source?.[field];
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    throw new ValidationError(`Field "${field}" must be an integer`);
  }
  if (opts.min !== undefined && raw < opts.min) {
    throw new ValidationError(`Field "${field}" must be >= ${opts.min}`);
  }
  if (opts.max !== undefined && raw > opts.max) {
    throw new ValidationError(`Field "${field}" must be <= ${opts.max}`);
  }
  return raw;
}

export function requireUuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new ValidationError(`Path parameter "${name}" must be a valid UUID`);
  }
  return value;
}

export function optionalUuidQuery(req: Request, name: string): string | undefined {
  const raw = req.query[name];
  if (raw === undefined) {
    return undefined;
  }
  const value = Array.isArray(raw) ? String(raw[0]) : String(raw);
  if (!UUID_PATTERN.test(value)) {
    throw new ValidationError(`Query parameter "${name}" must be a valid UUID`);
  }
  return value;
}

export function intQuery(
  req: Request,
  name: string,
  defaults: { fallback: number; min: number; max: number },
): number {
  const raw = req.query[name];
  if (raw === undefined) {
    return defaults.fallback;
  }
  const value = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!Number.isInteger(value) || value < defaults.min || value > defaults.max) {
    throw new ValidationError(
      `Query parameter "${name}" must be an integer between ${defaults.min} and ${defaults.max}`,
    );
  }
  return value;
}
