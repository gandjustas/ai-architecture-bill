import { Payment } from '../../domain/payment';
import { PaymentRepository } from '../ports';
import { Region } from '../../../../shared/region';

/**
 * Use case: список платежей определённого региона.
 * Платёж наследует регион доставки заказа, поэтому поддержка видит
 * только платежи по заказам своего региона.
 * Только чтение: возвраты намеренно недоступны здесь —
 * они выполняются исключительно через отмену заказа (сценарий CancelOrder).
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(region: Region): Promise<Payment[]> {
    const normalized = String(region ?? '').trim().toLowerCase();
    const all = await this.payments.findAll();
    return all.filter((payment) => payment.region === normalized);
  }
}
