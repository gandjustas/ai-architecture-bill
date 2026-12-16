import { canActInRegion, regionScopeOf, type Principal } from '../../shared/application/Principal';
import type { Page } from '../../shared/application/ports';
import { PaymentNotFoundError } from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { PaymentFilter, PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';

/**
 * Платёж видят его плательщик и сотрудники с правом payments.view_any (поддержка, администратор),
 * но только по заказам своего региона доставки. Сотрудник без региона чужих платежей не видит.
 * Просмотр ничего не меняет: вернуть деньги поддержка не может — возврат происходит только
 * при отмене оплаченного заказа его владельцем или сотрудником с правом orders.cancel_any.
 */
function canViewPayment(principal: Principal, payment: Payment): boolean {
  return payment.isPaidBy(principal.userId) || canActInRegion(principal, 'payments.view_any', payment.orderRegion);
}

export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentDto> {
    const payment = await this.payments.findById(paymentId);
    if (!payment || !canViewPayment(principal, payment)) {
      throw new PaymentNotFoundError(paymentId);
    }
    return toPaymentDto(payment);
  }
}

/**
 * Список платежей: свои — любому пользователю; поддержке и администратору — платежи
 * по заказам своего региона (с фильтрами по заказу и покупателю). Без региона — пустой список.
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(
    principal: Principal,
    query: { page: Page; orderId?: string; customerId?: string },
  ): Promise<PaymentDto[]> {
    const region = regionScopeOf(principal, 'payments.view_any');
    if (region === null) return [];
    const filter: PaymentFilter =
      region === undefined
        ? { orderId: query.orderId, customerId: principal.userId }
        : { orderId: query.orderId, customerId: query.customerId, orderRegion: region };
    const payments = await this.payments.list(filter, query.page);
    return payments.map(toPaymentDto);
  }
}
