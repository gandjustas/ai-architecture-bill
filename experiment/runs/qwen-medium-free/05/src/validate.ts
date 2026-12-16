import { ApiError } from './errors';
import { Currency } from './types';

export function asCurrency(value: unknown): Currency {
  if (value !== 'RUB' && value !== 'USD' && value !== 'EUR') {
    throw new ApiError(400, "Поле currency должно быть 'RUB', 'USD' или 'EUR'");
  }
  return value;
}

export function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ApiError(400, `Поле ${field} должно быть непустой строкой`);
  }
  return value.trim();
}

export function asInt(
  value: unknown,
  field: string,
  min: number,
  max: number = Number.MAX_SAFE_INTEGER
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(400, `Поле ${field} должно быть целым числом от ${min} до ${max}`);
  }
  return value;
}

export function asId(value: unknown, field = 'id'): number {
  return asInt(Number(value), field, 1);
}

export function asEmail(value: unknown): string {
  const email = asString(value, 'email').toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(400, 'Некорректный email');
  }
  return email;
}

export function asPassword(value: unknown): string {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    throw new ApiError(400, 'Пароль должен содержать от 8 до 128 символов');
  }
  return value;
}
