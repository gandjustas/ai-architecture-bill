import { HttpError } from './errors';

/** Убеждает, что тело запроса — JSON-объект, и возвращает его. */
export function requireBody(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'Ожидается JSON-объект в теле запроса');
  }
  return body as Record<string, unknown>;
}

/** Тело запроса, которое может отсутствовать (пустой объект вместо 400). */
export function optionalBody(body: unknown): Record<string, unknown> {
  if (body === undefined) return {};
  return requireBody(body);
}

export function getString(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number } = {},
): string {
  const value = obj[field];
  if (typeof value !== 'string') {
    throw new HttpError(400, `Поле "${field}" должно быть строкой`);
  }
  const trimmed = value.trim();
  const min = opts.min ?? 1;
  const max = opts.max ?? 1000;
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(400, `Поле "${field}" должно содержать от ${min} до ${max} символов`);
  }
  return trimmed;
}

/** Необязательное строковое поле: undefined, если не передано. */
export function getOptionalString(
  obj: Record<string, unknown>,
  field: string,
  opts: { min?: number; max?: number } = {},
): string | undefined {
  if (obj[field] === undefined) return undefined;
  return getString(obj, field, opts);
}

/** Необязательное целое число: undefined, если не передано. */
export function getOptionalInteger(
  obj: Record<string, unknown>,
  field: string,
  opts: { min: number; max?: number },
): number | undefined {
  if (obj[field] === undefined) return undefined;
  return getInteger(obj, field, opts);
}

export function getInteger(
  obj: Record<string, unknown>,
  field: string,
  opts: { min: number; max?: number },
): number {
  const raw = obj[field];
  const num = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof num !== 'number' || !Number.isInteger(num) || num < opts.min) {
    throw new HttpError(400, `Поле "${field}" должно быть целым числом не меньше ${opts.min}`);
  }
  if (opts.max !== undefined && num > opts.max) {
    throw new HttpError(400, `Поле "${field}" не должно превышать ${opts.max}`);
  }
  return num;
}

/** Разбор числового id из параметров пути. */
export function parseId(raw: unknown, name = 'id'): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new HttpError(400, `Некорректный ${name}`);
  }
  return num;
}

/** Разбор целочисленного параметра запроса со значением по умолчанию. */
export function parseQueryInt(
  raw: unknown,
  name: string,
  opts: { min: number; max?: number; default: number },
): number {
  if (raw === undefined) return opts.default;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < opts.min || (opts.max !== undefined && num > opts.max)) {
    throw new HttpError(400, `Параметр "${name}" должен быть целым числом от ${opts.min}`);
  }
  return num;
}
