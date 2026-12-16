import { canActInRegion, hasPermission, type Permission, type Principal } from '../../shared/application/Principal';
import { ForbiddenError } from '../../shared/domain/errors';
import { OrderNotFoundError } from '../domain/errors';
import type { Order } from '../domain/Order';

/**
 * Правила доступа к заказам:
 *   покупатель видит и отменяет только свои заказы (регион на это не влияет);
 *   менеджер и администратор видят и отменяют только заказы своего региона —
 *   регион доставки заказа должен совпадать с регионом сотрудника;
 *   сборку и доставку администратор отмечает тоже только в своём регионе.
 * Сотрудник без региона и заказ без адреса доставки под региональные права не попадают.
 * Заказ, который пользователю не виден, выглядит как несуществующий, чтобы не раскрывать его наличие.
 */
export function canViewOrder(principal: Principal, order: Order): boolean {
  return order.isOwnedBy(principal.userId) || canActInRegion(principal, 'orders.view_any', order.deliveryRegion);
}

export function assertCanViewOrder(principal: Principal, order: Order): void {
  if (!canViewOrder(principal, order)) throw new OrderNotFoundError(order.id);
}

export function assertCanCancelOrder(principal: Principal, order: Order): void {
  if (order.isOwnedBy(principal.userId)) return;
  if (canActInRegion(principal, 'orders.cancel_any', order.deliveryRegion)) return;
  assertCanViewOrder(principal, order);
  throw new ForbiddenError('Only the customer or staff of the delivery region can cancel this order', 'ORDER_CANCEL_FORBIDDEN');
}

/**
 * Служебное действие над заказом (сборка, доставка): нужно право и совпадение регионов.
 * Без права — 403; заказ чужого региона — как несуществующий.
 */
export function assertCanProcessOrder(principal: Principal, order: Order, permission: Permission): void {
  if (!hasPermission(principal, permission)) {
    throw new ForbiddenError(`Permission "${permission}" is required`);
  }
  if (!canActInRegion(principal, permission, order.deliveryRegion)) throw new OrderNotFoundError(order.id);
}
