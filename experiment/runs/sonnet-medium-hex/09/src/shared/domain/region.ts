import { ValidationError } from './errors';

/** Регион сравнивается без учёта регистра и пробелов по краям. */
export function normalizeRegion(value: string): string {
  const r = value.trim().toLowerCase();
  if (!r) throw new ValidationError('Регион не может быть пустым');
  return r;
}
