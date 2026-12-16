import { hasPermission, type Principal } from '../../shared/application/Principal';
import type { Page } from '../../shared/application/ports';
import { PaymentNotFoundError } from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';

/**
 * Платёж видят его плательщик и все, у кого есть право payments.view_any (поддержка, администратор).
 * Просмотр ничего не меняет: вернуть деньги поддержка не может — возврат происходит только
 * при отмене оплаченного заказа его владельцем или администратором.
 */
function canViewPayment(principal: Principal, payment: Payment): boolean {
  return payment.isPaidBy(principal.userId) || hasPermission(principal, 'payments.view_any');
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

/** Список платежей: свои — любому пользователю; все (с фильтрами) — поддержке и администратору. */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(
    principal: Principal,
    query: { page: Page; orderId?: string; customerId?: string },
  ): Promise<PaymentDto[]> {
    const customerId = hasPermission(principal, 'payments.view_any') ? query.customerId : principal.userId;
    const payments = await this.payments.list({ orderId: query.orderId, customerId }, query.page);
    return payments.map(toPaymentDto);
  }
}
