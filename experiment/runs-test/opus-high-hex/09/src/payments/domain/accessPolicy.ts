import { hasRole, type Actor, type Role } from '../../shared/domain/Actor';
import { sameRegion, type Region } from '../../shared/domain/region';

/**
 * Права ролей в контексте payments. Плательщик всегда видит свой платёж.
 * Персонал работает только с платежами по заказам своего региона (регион доставки заказа):
 * - поддержка и администратор видят такие платежи;
 * - возврат по чужому платежу инициируют менеджер или администратор своего региона (при отмене заказа);
 *   поддержка возвраты не проводит.
 */
const PAYMENT_VIEWERS: readonly Role[] = ['support', 'admin'];
const REFUNDERS: readonly Role[] = ['manager', 'admin'];

export const PaymentAccessPolicy = {
  /** Регион, платежи по заказам которого видит сотрудник; null — только свои платежи. */
  viewableRegion(actor: Actor): Region | null {
    return hasRole(actor, PAYMENT_VIEWERS) ? (actor.region ?? null) : null;
  },

  canViewRegionPayment(actor: Actor, orderRegion: Region | null): boolean {
    return hasRole(actor, PAYMENT_VIEWERS) && sameRegion(actor.region, orderRegion);
  },

  canRefundRegionPayment(actor: Actor, orderRegion: Region | null): boolean {
    return hasRole(actor, REFUNDERS) && sameRegion(actor.region, orderRegion);
  },
} as const;
