/** Нормализация региона: trim + схлопывание пробелов */
export function normalizeRegion(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized || null;
}

/** Сравнение регионов (без учёта регистра) */
export function sameRegion(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Извлекает регион из адреса доставки.
 * Конвенция: регион — первая часть адреса до первой запятой.
 * Пример: "Москва, ул. Ленина, 1" -> "Москва"
 * Адрес без запятой (или с пустой первой частью) — регион не указан -> null.
 */
export function extractRegion(address: unknown): string | null {
  if (typeof address !== 'string') return null;
  const parts = address.split(',');
  if (parts.length < 2) return null;
  const firstSegment = parts[0];
  const region = normalizeRegion(firstSegment);
  return region;
}
