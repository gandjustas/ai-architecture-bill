/**
 * Роли пользователей (общее ядро: роль хранит контекст users, а проверяют её все контексты).
 *   customer — покупатель: работает только со своими корзиной, заказами и платежами;
 *   manager  — менеджер: видит все заказы;
 *   support  — поддержка: видит все платежи, но не может инициировать возврат денег;
 *   admin    — администратор: всё, включая отмену любых заказов и назначение ролей.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;

export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}
