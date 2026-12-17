import { Payment } from '../../domain/payment';
import { PaymentRepository, PaymentGateway, PayPalGateway } from '../ports';
import { Currency } from '../../../../shared/currency';

export interface RefundOrderPaymentsInput {
  orderId: string;
  /** Валюта заказа — все платежи заказа должны быть в ней. */
  currency: Currency;
  /** Причина возврата — передаётся инициатором отмены. */
  reason: string;
}

export interface RefundOrderPaymentsResult {
  success: boolean;
  reason?: string;
  /** Количество возвращённых платежей. */
  refundedCount: number;
  /** Сумма возвращённых средств (в копейках). */
  refundedKopecks: number;
}

/**
 * Use case: возврат всех успешных платежей заказа (при отмене).
 * Каждый платёж возвращается через того же провайдера, которым он проводился:
 * карточный шлюз — refund по идентификатору операции, PayPal — refundPayment
 * по идентификатору платежа. Неуспешные платежи игнорируются.
 *
 * Если какой-то из возвратов отклонён провайдером, use case останавливается
 * и сообщает об этом: уже возвращённые платежи помечены как 'refunded',
 * повторный запуск вернёт остаток.
 */
export class RefundOrderPayments {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      cardGateway: PaymentGateway;
      paypalGateway: PayPalGateway;
    }
  ) {}

  async execute(input: RefundOrderPaymentsInput): Promise<RefundOrderPaymentsResult> {
    const payments = await this.deps.payments.findByOrderId(input.orderId);
    const successful = payments.filter((p) => p.status === 'succeeded');

    if (successful.length === 0) {
      // Возвращать нечего — это не ошибка.
      return { success: true, refundedCount: 0, refundedKopecks: 0 };
    }

    let refundedCount = 0;
    let refundedKopecks = 0;

    for (const payment of successful) {
      // Платёж и возврат выполняются в одной валюте — валюте заказа.
      if (payment.currency !== input.currency) {
        return {
          success: false,
          reason: `Валюта платежа (${payment.currency}) не совпадает с валютой заказа (${input.currency})`,
          refundedCount,
          refundedKopecks,
        };
      }

      const result =
        payment.method === 'card'
          ? await this.deps.cardGateway.refund({
              orderId: payment.orderId,
              amountKopecks: payment.amountKopecks,
              currency: payment.currency,
              transactionId: payment.externalId,
              reason: input.reason,
            })
          : await this.deps.paypalGateway.refundPayment(payment.externalId ?? '', input.reason);

      if (!result.success) {
        return {
          success: false,
          reason: result.reason ?? 'Провайдер отклонил возврат',
          refundedCount,
          refundedKopecks,
        };
      }

      payment.markRefunded();
      await this.deps.payments.save(payment);
      refundedCount += 1;
      refundedKopecks += payment.amountKopecks;
    }

    return { success: true, refundedCount, refundedKopecks };
  }
}
