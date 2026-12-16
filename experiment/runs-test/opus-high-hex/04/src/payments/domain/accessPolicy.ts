import { hasRole, type Actor } from '../../shared/domain/Actor';

/** Права ролей в контексте payments. Плательщик всегда видит свой платёж. */
export const PaymentAccessPolicy = {
  /** Поддержка и администратор видят все платежи. */
  canViewAllPayments(actor: Actor): boolean {
    return hasRole(actor, ['support', 'admin']);
  },

  /**
   * Возврат по чужому платежу может инициировать только администратор; плательщик — по своему
   * (при отмене своего заказа). Поддержка платежи видит, но возвраты не проводит.
   */
  canRefundAnyPayment(actor: Actor): boolean {
    return hasRole(actor, ['admin']);
  },
} as const;
