import { z } from 'zod';

/**
 * Роли и права.
 *
 *  customer — покупатель: корзина, свои заказы, оплата и отмена своих заказов, свои платежи;
 *  manager  — менеджер: видит все заказы (только чтение);
 *  support  — поддержка: видит платежи (только чтение). Заказы не отменяет, возвраты не делает;
 *  admin    — администратор: видит все заказы и платежи, отменяет любые заказы (при оплаченном —
 *             с возвратом денег), отмечает доставку, управляет товарами и пользователями.
 *
 * Возврат денег происходит только как часть отмены оплаченного заказа, поэтому отдельного права
 * на возврат нет: его получают те, кто может отменить заказ — владелец-покупатель (свой заказ)
 * и администратор (любой). Менеджер и поддержка отменить заказ, а значит и сделать возврат, не могут.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const roleSchema = z.enum(ROLES);

export type Permission =
  | 'cart:use' //            корзина и оформление заказа
  | 'orders:own' //          работа со своими заказами (просмотр, оплата, отмена)
  | 'payments:read_own' //   просмотр платежей по своим заказам
  | 'orders:read_all' //     просмотр заказов всех покупателей
  | 'orders:cancel_any' //   отмена любых заказов (и возврат денег по оплаченным)
  | 'orders:assemble' //     отметка «сборка начата»
  | 'orders:deliver' //      отметка «доставлен»
  | 'payments:read_all' //   просмотр платежей по всем заказам
  | 'products:manage' //     создание, изменение и скрытие товаров
  | 'users:manage'; //       создание пользователей и смена ролей

const GRANTS: Record<Role, readonly Permission[]> = {
  customer: ['cart:use', 'orders:own', 'payments:read_own'],
  manager: ['orders:read_all'],
  support: ['payments:read_all'],
  admin: [
    'orders:read_all',
    'orders:cancel_any',
    'orders:assemble',
    'orders:deliver',
    'payments:read_all',
    'products:manage',
    'users:manage',
  ],
};

export function can(role: Role, permission: Permission): boolean {
  return GRANTS[role].includes(permission);
}
