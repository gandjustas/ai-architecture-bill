import { isAdmin, type Principal } from '../../shared/application/Principal';
import { PaymentNotFoundError } from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';

/** Платёж видит его плательщик и администратор. */
export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentDto> {
    const payment = await this.payments.findById(paymentId);
    if (!payment || (!isAdmin(principal) && !payment.isPaidBy(principal.userId))) {
      throw new PaymentNotFoundError(paymentId);
    }
    return toPaymentDto(payment);
  }
}
