import { PaymentClient, ChargePaymentInput, ChargePaymentResult, RefundPaymentInput, PaymentMethod } from '../../contexts/orders/application/ports';
import { ProcessPayment } from '../../contexts/payments/application/use-cases/process-payment';
import { RefundPayment } from '../../contexts/payments/application/use-cases/refund-payment';

/**
 * Infrastructure-адаптер: порт PaymentClient контекста orders
 * делегирует вызовы use case'ам контекста payments (оплата и возврат).
 */
export class PaymentClientAdapter implements PaymentClient {
  constructor(
    private readonly processPayment: ProcessPayment,
    private readonly refundPayment: RefundPayment
  ) {}

  async charge(input: ChargePaymentInput): Promise<ChargePaymentResult> {
    const method: 'card' | 'paypal' = input.method === 'paypal' ? 'paypal' : 'card';
    const payment = await this.processPayment.execute({
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });
    return {
      success: payment.status === 'succeeded',
      reason: payment.status === 'failed' ? 'Платёж отклонён платёжным шлюзом' : undefined,
    };
  }

  async refund(input: RefundPaymentInput): Promise<ChargePaymentResult> {
    // Контекст payments сам определит провайдера по сохранённому платежу заказа;
    // причина отмены передаётся в возврат.
    const result = await this.refundPayment.execute(input);
    return { success: result.success, reason: result.reason };
  }
}

// PaymentMethod реэкспортируется для типизации в других адаптерах.
export type { PaymentMethod };
