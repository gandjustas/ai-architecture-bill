import { Actor } from '../../shared/domain/ports';

/** Поддержка и администратор видят все платежи; остальные - только свои. */
export const canViewAllPayments = (actor: Actor): boolean => actor.role === 'support' || actor.role === 'admin';

/** Возврат вручную может инициировать только администратор (поддержка - только просмотр). */
export const canRefund = (actor: Actor): boolean => actor.role === 'admin';
