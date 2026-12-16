import { hasRole, type Actor } from '../../shared/domain/Actor';

/**
 * Права ролей в контексте orders. Владелец всегда видит и может отменить свой заказ;
 * здесь — что разрешено сверх этого.
 */
export const OrderAccessPolicy = {
  /** Менеджер и администратор видят все заказы; покупатель и поддержка — только свои. */
  canViewAllOrders(actor: Actor): boolean {
    return hasRole(actor, ['manager', 'admin']);
  },

  /** Отменять чужие заказы может только администратор. */
  canCancelAnyOrder(actor: Actor): boolean {
    return hasRole(actor, ['admin']);
  },

  /** Начинать сборку могут менеджер и администратор. */
  canStartAssembly(actor: Actor): boolean {
    return hasRole(actor, ['manager', 'admin']);
  },

  /** Отмечать доставку может только администратор. */
  canMarkDelivered(actor: Actor): boolean {
    return hasRole(actor, ['admin']);
  },
} as const;
