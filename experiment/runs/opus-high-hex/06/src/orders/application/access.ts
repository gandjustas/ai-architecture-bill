import { hasPermission, type Principal } from '../../shared/application/Principal';
import { ForbiddenError } from '../../shared/domain/errors';
import { OrderNotFoundError } from '../domain/errors';
import type { Order } from '../domain/Order';

/**
 * Правила доступа к заказам:
 *   покупатель видит и отменяет только свои заказы;
 *   менеджер (orders.view_any) видит все заказы, но отменить чужой не может;
 *   администратор (orders.cancel_any) может отменить любой заказ.
 * Заказ, который пользователю не виден, выглядит как несуществующий, чтобы не раскрывать его наличие.
 */
export function canViewOrder(principal: Principal, order: Order): boolean {
  return order.isOwnedBy(principal.userId) || hasPermission(principal, 'orders.view_any');
}

export function assertCanViewOrder(principal: Principal, order: Order): void {
  if (!canViewOrder(principal, order)) throw new OrderNotFoundError(order.id);
}

export function assertCanCancelOrder(principal: Principal, order: Order): void {
  if (order.isOwnedBy(principal.userId) || hasPermission(principal, 'orders.cancel_any')) return;
  assertCanViewOrder(principal, order);
  throw new ForbiddenError('Only the customer or an administrator can cancel this order', 'ORDER_CANCEL_FORBIDDEN');
}
