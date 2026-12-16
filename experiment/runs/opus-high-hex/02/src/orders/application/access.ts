import { isAdmin, type Principal } from '../../shared/application/Principal';
import { OrderNotFoundError } from '../domain/errors';
import type { Order } from '../domain/Order';

/**
 * Покупатель видит и меняет только свои заказы, администратор — любые.
 * Чужой заказ выглядит как несуществующий, чтобы не раскрывать его наличие.
 */
export function assertCanAccessOrder(principal: Principal, order: Order): void {
  if (!isAdmin(principal) && !order.isOwnedBy(principal.userId)) {
    throw new OrderNotFoundError(order.id);
  }
}
