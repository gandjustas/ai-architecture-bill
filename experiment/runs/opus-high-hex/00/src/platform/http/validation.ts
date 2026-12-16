import type { Request } from 'express';
import { NotFoundError, ValidationError } from '../../shared/domain/errors';
import type { Page } from '../../shared/application/ports';

/**
 * Разбор и проверка формы HTTP-запроса (типы полей). Бизнес-правила
 * проверяются в домене, здесь — только то, что относится к транспорту.
 */
export type JsonObject = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bodyOf(req: Request): JsonObject {
  return asObject(req.body, 'Request body');
}

export function asObject(value: unknown, field: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError(`${field} must be a JSON object`);
  }
  return value as JsonObject;
}

export function requireString(body: JsonObject, field: string): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new ValidationError(`Field "${field}" must be a non-empty string`);
  }
  return value;
}

export function optionalString(body: JsonObject, field: string): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new ValidationError(`Field "${field}" must be a string`);
  return value;
}

export function requireInteger(body: JsonObject, field: string): number {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ValidationError(`Field "${field}" must be an integer`);
  }
  return value;
}

export function optionalInteger(body: JsonObject, field: string): number | undefined {
  if (body[field] === undefined || body[field] === null) return undefined;
  return requireInteger(body, field);
}

export function requireUuid(body: JsonObject, field: string): string {
  const value = requireString(body, field);
  if (!UUID_RE.test(value)) throw new ValidationError(`Field "${field}" must be a UUID`);
  return value.toLowerCase();
}

/** Некорректный идентификатор в пути — это просто несуществующий ресурс. */
export function uuidParam(req: Request, name: string): string {
  const value = req.params[name];
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new NotFoundError('Resource not found');
  }
  return value.toLowerCase();
}

export function optionalUuidQuery(req: Request, name: string): string | undefined {
  const value = req.query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new ValidationError(`Query parameter "${name}" must be a UUID`);
  }
  return value.toLowerCase();
}

function queryInteger(req: Request, name: string, fallback: number, min: number, max: number): number {
  const raw = req.query[name];
  if (raw === undefined) return fallback;
  const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`Query parameter "${name}" must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function pageOf(req: Request): Page {
  return {
    limit: queryInteger(req, 'limit', 20, 1, 100),
    offset: queryInteger(req, 'offset', 0, 0, 1_000_000),
  };
}
