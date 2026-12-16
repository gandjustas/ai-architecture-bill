/** BIGINT приходит из pg строкой: переводим в number с проверкой точности. */
export function toSafeInteger(value: string | number, column: string): number {
  const result = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new Error(`Column ${column} holds a value that is not a safe integer: ${String(value)}`);
  }
  return result;
}

/** Нарушение уникального ограничения (SQLSTATE 23505). */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const pgError = error as { code?: unknown; constraint?: unknown };
  return pgError.code === '23505' && (constraint === undefined || pgError.constraint === constraint);
}
