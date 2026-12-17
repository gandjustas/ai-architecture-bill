import { PaymentClient, ChargePaymentInput, ChargePaymentResult } from '../../contexts/orders/application/ports';
import { ProcessPayment } from '../../contexts/payments/application/use-cases/process-payment';

/**
 * Infrastructure-адаптер: порт PaymentClient контекста orders
 * делегирует вызов use case'у контекста payments.
 */
export class PaymentClientAdapter implements PaymentClient {
  constructor(private readonly processPayment: ProcessPayment) {}

  async charge(input: ChargePaymentInput): Promise<ChargePaymentResult> {
    const payment = await this.processPayment.execute({
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      cardNumber: input.cardNumber,
    });
    return {
      success: payment.status === 'succeeded',
      reason: payment.status === 'failed' ? 'Платёж отклонён платёжным шлюзом' : undefined,
    };
  }
}
