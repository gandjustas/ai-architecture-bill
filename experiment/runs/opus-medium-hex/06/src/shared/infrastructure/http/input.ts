import type { Request } from 'express';
import { parseCurrency } from '../../domain/currency';
import { ValidationError } from '../../domain/errors';
import { MoneyDto } from '../../domain/money';

/** Помощники для разбора тела запроса во входящих HTTP-адаптерах. */
export type Body = Record<string, unknown>;

export function bodyOf(req: Request): Body {
  return objectValue(req.body, 'тело запроса');
}

export function objectValue(value: unknown, name: string): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError(`Ожидается JSON-объект: ${name}`);
  }
  return value as Body;
}

export function requireString(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== 'string') {
    throw new ValidationError(`Поле «${key}» должно быть строкой`);
  }
  return value;
}

export function optionalString(body: Body, key: string): string | undefined {
  return body[key] === undefined ? undefined : requireString(body, key);
}

export function requireInt(body: Body, key: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ValidationError(`Поле «${key}» должно быть целым числом`);
  }
  return value;
}

export function optionalInt(body: Body, key: string): number | undefined {
  return body[key] === undefined ? undefined : requireInt(body, key);
}

/** Денежное поле вида { "amountMinor": 199900, "currency": "RUB" }. */
export function requireMoney(body: Body, key: string): MoneyDto {
  const money = objectValue(body[key], key);
  return { amountMinor: requireInt(money, 'amountMinor'), currency: parseCurrency(money.currency) };
}

export function optionalMoney(body: Body, key: string): MoneyDto | undefined {
  return body[key] === undefined ? undefined : requireMoney(body, key);
}
