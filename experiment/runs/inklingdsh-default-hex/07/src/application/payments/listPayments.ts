import { Payment } from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { ValidationError } from '../../domain/shared/errors';

/** Lists all payments — used by support/admin to inspect payments. */
export class ListPaymentsUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(): Promise<Payment[]> {
    return this.payments.findAll();
  }
}

/** Returns a single payment — used by support/admin. */
export class GetPaymentUseCase {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(paymentId: string): Promise<Payment | null> {
    if (!paymentId) throw new ValidationError('paymentId is required');
    return this.payments.findById(paymentId);
  }
}
