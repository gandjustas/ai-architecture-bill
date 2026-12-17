import { PaymentRepository } from '../ports';

/**
 * Use case: сумма уже успешно проведённых платежей по заказу.
 * Возвращаемые платежи ('refunded') в сумму не входят.
 * Используется контекстом orders для контроля частичных оплат и запрет переплаты.
 */
export class GetOrderPaidAmount {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(orderId: string): Promise<number> {
    const payments = await this.payments.findByOrderId(orderId);
    return payments
      .filter((p) => p.status === 'succeeded')
      .reduce((sum, p) => sum + p.amountKopecks, 0);
  }
}
