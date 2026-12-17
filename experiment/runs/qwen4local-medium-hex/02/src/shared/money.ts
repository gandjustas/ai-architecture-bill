import { DomainError } from './errors';

/**
 * Деньги во всём проекте хранятся и передаются целыми числами — в копейках.
 * Никаких float-операций с деньгами.
 */
export type Kopecks = number;

export function assertKopecks(value: number): Kopecks {
  if (!Number.isInteger(value) || value < 0) {
    throw new DomainError('Сумма должна быть неотрицательным целым числом копеек');
  }
  return value;
}

export function sumKopecks(values: readonly number[]): Kopecks {
  let total = 0;
  for (const v of values) total += assertKopecks(v);
  return total;
}

/** Только для отображения в ответах API. */
export function formatKopecks(kopecks: Kopecks): string {
  return (kopecks / 100).toFixed(2) + ' ₽';
}
