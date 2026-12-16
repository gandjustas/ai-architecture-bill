import type { PaymentsGateway, RefundOutcome, RefundRequest } from '../../orders';
import { type PaymentsApi } from '../../payments';
import { DomainError } from '../../shared/domain/errors';

/** Реализует порт контекста orders через публичный интерфейс контекста payments. */
export class PaymentsGatewayAdapter implements PaymentsGateway {
  constructor(private readonly payments: PaymentsApi) {}

  async refund(request: RefundRequest): Promise<RefundOutcome> {
    try {
      const refund = await this.payments.refundPayment(request);
      return { ok: true, refundId: refund.id, amountKopecks: refund.amountKopecks, currency: refund.currency, method: refund.method };
    } catch (error) {
      // Бизнес-отказ платёжного контекста переводим в язык orders; технические ошибки пробрасываем.
      if (error instanceof DomainError && error.kind !== 'validation') {
        return { ok: false, reason: String(error.details?.reason ?? error.code) };
      }
      throw error;
    }
  }
}
