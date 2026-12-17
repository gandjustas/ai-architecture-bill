import { randomUUID } from 'crypto';

/**
 * Генерация идентификаторов.
 * Используется только стандартный crypto Node.js; при необходимости легко
 * подменяется на собственный порт (гексагональный подход).
 */
export function randomId(): string {
  return randomUUID();
}
