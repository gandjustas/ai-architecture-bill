import {
  PaymentClient,
  ChargePaymentInput,
  ChargePaymentResult,
  RefundOrderInput,
  RefundOrderResult,
  PaymentMethod,
} from '../../contexts/orders/application/ports';
import { ProcessPayment } from '../../contexts/payments/application/use-cases/process-payment';
import { RefundOrderPayments } from '../../contexts/payments/application/use-cases/refund-payment';
import { GetOrderPaidAmount } from '../../contexts/payments/application/use-cases/get-order-paid-amount';

/**
 * Infrastructure-адаптер: порт PaymentClient контекста orders
 * делегирует вызовы use case'ам контекста payments (оплата, учёт оплаченного,
 * возврат всех успешных платежей).
 */
export class PaymentClientAdapter implements PaymentClient {
  constructor(
    private readonly processPayment: ProcessPayment,
    private readonly getOrderPaidAmount: GetOrderPaidAmount,
    private readonly refundOrderPayments: RefundOrderPayments
  ) {}

  async charge(input: ChargePaymentInput): Promise<ChargePaymentResult> {
    const method: 'card' | 'paypal' = input.method === 'paypal' ? 'paypal' : 'card';
    const payment = await this.processPayment.execute({
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      region: input.region,
      method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });
    return {
      success: payment.status === 'succeeded',
      reason: payment.status === 'failed' ? 'Платёж отклонён платёжным шлюзом' : undefined,
    };
  }

  async getPaidAmount(input: { orderId: string }): Promise<{ amountKopecks: number }> {
    return { amountKopecks: await this.getOrderPaidAmount.execute(input.orderId) };
  }

  async refundOrder(input: RefundOrderInput): Promise<RefundOrderResult> {
    // Контекст payments сам определит провайдеров по сохранённым платежам заказа
    // и вернёт все успешные платежи; причина отмены передаётся в возвраты.
    const result = await this.refundOrderPayments.execute({
      orderId: input.orderId,
      currency: input.currency,
      reason: input.reason,
    });
    return {
      success: result.success,
      reason: result.reason,
      refundedCount: result.refundedCount,
      refundedKopecks: result.refundedKopecks,
    };
  }
}

// PaymentMethod реэкспортируется для типизации в других адаптерах.
export type { PaymentMethod };
