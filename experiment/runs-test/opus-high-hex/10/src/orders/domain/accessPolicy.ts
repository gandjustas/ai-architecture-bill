import { hasRole, type Actor, type Role } from '../../shared/domain/Actor';
import { sameRegion, type Region } from '../../shared/domain/region';

/**
 * Права ролей в контексте orders. Покупатель (владелец) всегда видит и может отменить свой заказ.
 * Персонал работает только с заказами своего региона (регион доставки заказа = регион сотрудника):
 * - менеджер и администратор видят и отменяют заказы своего региона, начинают их сборку,
 *   возвращают деньги за часть позиций;
 * - доставку отмечает администратор своего региона;
 * - поддержка чужих заказов не видит.
 * Сотрудник без региона чужих заказов не видит.
 */
const ORDER_STAFF: readonly Role[] = ['manager', 'admin'];

function staffOfRegion(actor: Actor, roles: readonly Role[], orderRegion: Region | null): boolean {
  return hasRole(actor, roles) && sameRegion(actor.region, orderRegion);
}

export const OrderAccessPolicy = {
  /** Регион, все заказы которого видит сотрудник; null — только свои заказы. */
  viewableRegion(actor: Actor): Region | null {
    return hasRole(actor, ORDER_STAFF) ? (actor.region ?? null) : null;
  },

  canViewRegionOrder(actor: Actor, orderRegion: Region | null): boolean {
    return staffOfRegion(actor, ORDER_STAFF, orderRegion);
  },

  canCancelRegionOrder(actor: Actor, orderRegion: Region | null): boolean {
    return staffOfRegion(actor, ORDER_STAFF, orderRegion);
  },

  /** Роль, которой вообще разрешено начинать сборку (регион проверяется отдельно). */
  /** Вернуть деньги за часть позиций (без отмены) могут менеджер и администратор региона заказа. */
  canReturnItems(actor: Actor, orderRegion: Region | null): boolean {
    return staffOfRegion(actor, ORDER_STAFF, orderRegion);
  },

  mayStartAssembly(actor: Actor): boolean {
    return hasRole(actor, ORDER_STAFF);
  },

  canStartAssembly(actor: Actor, orderRegion: Region | null): boolean {
    return staffOfRegion(actor, ORDER_STAFF, orderRegion);
  },

  mayMarkDelivered(actor: Actor): boolean {
    return hasRole(actor, ['admin']);
  },

  canMarkDelivered(actor: Actor, orderRegion: Region | null): boolean {
    return staffOfRegion(actor, ['admin'], orderRegion);
  },
} as const;
