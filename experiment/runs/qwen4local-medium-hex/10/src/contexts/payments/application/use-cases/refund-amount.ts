import { PaymentRepository, PaymentGateway, PayPalGateway } from '../ports';
import { Currency } from '../../../../shared/currency';

export interface RefundAmountInput {
  orderId: string;
  /** Сумма возврата (в копейках валюты заказа). */
  amountKopecks: number;
  /** Валюта заказа — все платежи заказа должны быть в ней. */
  currency: Currency;
  /** Причина возврата — передаётся инициатором. */
  reason: string;
}

export interface RefundedPart {
  paymentId: string;
  amountKopecks: number;
}

export interface RefundAmountResult {
  success: boolean;
  reason?: string;
  /** Фактическое распределение возврата по платежам. */
  refundedParts: RefundedPart[];
}

/**
 * Use case: возврат заданной суммы по заказу, оплаченному несколькими платежами.
 * Сумма распределяется по успешным платежам (от раннего к позднему):
 * каждый платёж возвращается через своего провайдера, частично — до остатка.
 * Возврат не может превышать сумму доступных (невозвращённых) частей платежей.
 */
export class RefundAmount {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      cardGateway: PaymentGateway;
      paypalGateway: PayPalGateway;
    }
  ) {}

  async execute(input: RefundAmountInput): Promise<RefundAmountResult> {
    if (!Number.isInteger(input.amountKopecks) || input.amountKopecks <= 0) {
      return { success: false, reason: 'Некорректная сумма возврата', refundedParts: [] };
    }

    const payments = (await this.deps.payments.findByOrderId(input.orderId))
      .filter((p) => p.status === 'succeeded' && p.refundableKopecks > 0)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    const availableTotal = payments.reduce((sum, p) => sum + p.refundableKopecks, 0);
    if (availableTotal < input.amountKopecks) {
      return {
        success: false,
        reason: `Сумма возврата превышает доступные платежи (доступно ${availableTotal} коп.)`,
        refundedParts: [],
      };
    }

    let remaining = input.amountKopecks;
    const refundedParts: RefundedPart[] = [];

    for (const payment of payments) {
      if (remaining <= 0) break;

      if (payment.currency !== input.currency) {
        return {
          success: false,
          reason: `Валюта платежа (${payment.currency}) не совпадает с валютой заказа (${input.currency})`,
          refundedParts,
        };
      }

      const part = Math.min(payment.refundableKopecks, remaining);
      const result =
        payment.method === 'card'
          ? await this.deps.cardGateway.refund({
              orderId: payment.orderId,
              amountKopecks: part,
              currency: payment.currency,
              transactionId: payment.externalId,
              reason: input.reason,
            })
          : await this.deps.paypalGateway.refundPayment(payment.externalId ?? '', input.reason);

      if (!result.success) {
        return {
          success: false,
          reason: result.reason ?? 'Провайдер отклонил возврат',
          refundedParts,
        };
      }

      payment.refund(part);
      await this.deps.payments.save(payment);
      refundedParts.push({ paymentId: payment.id, amountKopecks: part });
      remaining -= part;
    }

    return { success: true, refundedParts };
  }
}
