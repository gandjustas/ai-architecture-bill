import { Payment } from '../../domain/payment';
import { PaymentRepository, PaymentGateway, PayPalGateway, GatewayResult } from '../ports';
import { Currency } from '../../../../shared/currency';

export interface RefundPaymentInput {
  orderId: string;
  amountKopecks: number;
  /** Валюта возврата — всегда валюта заказа. */
  currency: Currency;
  /** Причина возврата — передаётся инициатором отмены. */
  reason: string;
}

/**
 * Use case: возврат средств за заказ.
 * Возврат идёт через того же провайдера, которым проводился платёж:
 * способ оплаты определяется по сохранённому платежу, а не выбирается заново.
 */
export class RefundPayment {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      cardGateway: PaymentGateway;
      paypalGateway: PayPalGateway;
    }
  ) {}

  async execute(input: RefundPaymentInput): Promise<GatewayResult> {
    const payments = await this.deps.payments.findByOrderId(input.orderId);
    // Берём последний успешный платёж по заказу.
    const payment: Payment | undefined = [...payments]
      .reverse()
      .find((p) => p.status === 'succeeded');

    if (!payment) {
      return { success: false, reason: 'Успешный платёж по заказу не найден' };
    }
    // Платёж и возврат выполняются в одной валюте — валюта заказа.
    if (payment.currency !== input.currency) {
      return {
        success: false,
        reason: `Валюта возврата (${input.currency}) не совпадает с валютой платежа (${payment.currency})`,
      };
    }

    const result =
      payment.method === 'card'
        ? await this.deps.cardGateway.refund({
            orderId: payment.orderId,
            amountKopecks: input.amountKopecks,
            currency: payment.currency,
            transactionId: payment.externalId,
            reason: input.reason,
          })
        : await this.deps.paypalGateway.refundPayment(payment.externalId ?? '', input.reason);

    if (result.success) {
      payment.markRefunded();
      await this.deps.payments.save(payment);
    }
    return result;
  }
}
