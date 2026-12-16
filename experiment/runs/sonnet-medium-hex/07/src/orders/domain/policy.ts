import { Actor } from '../../shared/domain/ports';

/** Менеджер и администратор видят все заказы; остальные - только свои. */
export const canViewAllOrders = (actor: Actor): boolean => actor.role === 'manager' || actor.role === 'admin';

/** Отменять чужие заказы может только администратор (менеджер - только просмотр). */
export const canCancelAnyOrder = (actor: Actor): boolean => actor.role === 'admin';

/** Начать сборку могут менеджер и администратор. */
export const canStartAssembly = (actor: Actor): boolean => actor.role === 'manager' || actor.role === 'admin';
