import { Actor } from '../../shared/domain/ports';

/** Администратор видит все платежи (ограничение по региону на него не распространяется). */
export const canViewAllPayments = (actor: Actor): boolean => actor.role === 'admin';

/** Поддержка видит платежи только по заказам своего региона. */
export const isRegionalSupport = (actor: Actor): boolean => actor.role === 'support' && actor.region !== null;

/** Возврат вручную может инициировать только администратор (поддержка - только просмотр). */
export const canRefund = (actor: Actor): boolean => actor.role === 'admin';
