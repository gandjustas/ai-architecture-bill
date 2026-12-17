import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../ports';

/**
 * Use case: список платежей.
 * Только чтение: возвраты намеренно не доступны здесь —
 * они выполняются исключительно через отмену заказа (сценарий CancelOrder).
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(): Promise<Payment[]> {
    return this.payments.findAll();
  }
}
