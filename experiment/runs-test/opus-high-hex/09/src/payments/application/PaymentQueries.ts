import type { Actor } from '../../shared/domain/Actor';
import { ValidationError } from '../../shared/domain/errors';
import { PaymentAccessPolicy } from '../domain/accessPolicy';
import { PaymentNotFoundError } from '../domain/errors';
import { PAYMENT_METHODS, PAYMENT_STATUSES } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';

export interface ListPaymentsQuery {
  readonly orderId?: string;
  readonly status?: string;
  readonly method?: string;
}

const MAX_PAYMENTS = 200;

/** Список платежей: покупатель видит свои; поддержка и администратор — ещё и все платежи по заказам своего региона. */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor, query: ListPaymentsQuery = {}): Promise<PaymentDto[]> {
    const status = query.status === undefined ? undefined : parseEnum(query.status, PAYMENT_STATUSES, 'status');
    const method = query.method === undefined ? undefined : parseEnum(query.method, PAYMENT_METHODS, 'method');
    const visibleTo = { payerId: actor.userId, region: PaymentAccessPolicy.viewableRegion(actor) };
    const payments = await this.payments.list({ visibleTo, orderId: query.orderId, status, method }, MAX_PAYMENTS);
    return payments.map(toPaymentDto);
  }
}

function parseEnum<T extends string>(value: string, allowed: readonly T[], field: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ValidationError(`invalid_${field}`, `${field} must be one of: ${allowed.join(', ')}`, { field });
  }
  return value as T;
}

export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor, paymentId: string): Promise<PaymentDto> {
    const payment = await this.payments.findById(paymentId);
    if (!payment || !payment.isVisibleTo(actor)) throw new PaymentNotFoundError(paymentId);
    return toPaymentDto(payment);
  }
}
