import { Actor } from '../../shared/domain/ports';
import { Order } from './Order';

const sameRegion = (actor: Actor, order: Order): boolean =>
  actor.region !== null && actor.region === order.deliveryRegion;

/** Менеджер и администратор - региональный персонал: работают только с заказами своего региона. */
export const isRegionalStaff = (actor: Actor): boolean =>
  (actor.role === 'manager' || actor.role === 'admin') && actor.region !== null;

/** Видит заказ: владелец, либо менеджер/администратор того же региона доставки. */
export const canViewOrder = (actor: Actor, order: Order): boolean =>
  order.userId === actor.userId || (isRegionalStaff(actor) && sameRegion(actor, order));

/** Отменяет заказ: владелец, либо администратор региона заказа (менеджер - только просмотр). */
export const canCancelOrder = (actor: Actor, order: Order): boolean =>
  order.userId === actor.userId || (actor.role === 'admin' && sameRegion(actor, order));

/** Начать сборку: менеджер/администратор региона заказа. */
export const canStartAssembly = (actor: Actor, order: Order): boolean =>
  isRegionalStaff(actor) && sameRegion(actor, order);

/** Отметить доставку: администратор региона заказа. */
export const canDeliver = (actor: Actor, order: Order): boolean =>
  actor.role === 'admin' && sameRegion(actor, order);

/** Вернуть деньги за часть позиций: менеджер/администратор региона заказа. */
export const canReturnItems = (actor: Actor, order: Order): boolean =>
  isRegionalStaff(actor) && sameRegion(actor, order);
