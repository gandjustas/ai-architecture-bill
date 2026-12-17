/**
 * Shared kernel: регион.
 * Регион — свободная строковая метка (нормализуется: trim + lower-case).
 * Используется пользователями (регион сотрудника), заказами (регион доставки)
 * и платежами (наследуется от заказа) для ограничения видимости.
 */
export type Region = string;

export const MAX_REGION_LENGTH = 50;

/** Нормализует регион; возвращает null, если значение некорректно. */
export function normalizeRegion(value: unknown): Region | null {
  const region = String(value ?? '').trim().toLowerCase();
  if (!region || region.length > MAX_REGION_LENGTH) return null;
  return region;
}
