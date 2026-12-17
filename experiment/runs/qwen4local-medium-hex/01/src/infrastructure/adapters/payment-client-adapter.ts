import { PaymentClient, ChargePaymentInput, ChargePaymentResult, PaymentMethod } from '../../contexts/orders/application/ports';
import { ProcessPayment } from '../../contexts/payments/application/use-cases/process-payment';

/**
 * Infrastructure-адаптер: порт PaymentClient контекста orders
 * делегирует вызов use case'у контекста payments, сопоставляя способ оплаты.
 */
export class PaymentClientAdapter implements PaymentClient {
  constructor(private readonly processPayment: ProcessPayment) {}

  async charge(input: ChargePaymentInput): Promise<ChargePaymentResult> {
    const method: 'card' | 'paypal' = input.method === 'paypal' ? 'paypal' : 'card';
    const payment = await this.processPayment.execute({
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });
    return {
      success: payment.status === 'succeeded',
      reason: payment.status === 'failed' ? 'Платёж отклонён платёжным шлюзом' : undefined,
    };
  }
}

// PaymentMethod реэкспортируется для типизации в других адаптерах.
export type { PaymentMethod };
