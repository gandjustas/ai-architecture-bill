import { randomUUID } from 'node:crypto';
import {
  CardChargeRequest,
  CardChargeResult,
  CardPaymentGateway,
  ProviderRefundRequest,
  ProviderRefundResult,
} from '../application/ports';

/**
 * Заглушка карточного платёжного шлюза.
 * Тестовые карты (проходят проверку Луна):
 *   4242 4242 4242 4242 — успешная оплата;
 *   4000 0000 0000 0002 — отказ «недостаточно средств»;
 *   4000 0000 0000 0069 — отказ «карта заблокирована».
 * Любая другая валидная карта считается успешной.
 */
export class StubCardPaymentGateway implements CardPaymentGateway {
  async charge(request: CardChargeRequest): Promise<CardChargeResult> {
    switch (request.card.number) {
      case '4000000000000002':
        return { approved: false, reason: 'недостаточно средств' };
      case '4000000000000069':
        return { approved: false, reason: 'карта заблокирована' };
      default:
        return { approved: true, transactionId: `stub_${randomUUID()}` };
    }
  }

  /** Возврат по любому списанию заглушки проходит успешно (идемпотентно по ключу). */
  private readonly refunds = new Map<string, string>();

  async refund(request: ProviderRefundRequest): Promise<ProviderRefundResult> {
    if (!request.transactionId.startsWith('stub_')) {
      return { approved: false, reason: 'списание не найдено у провайдера' };
    }
    const existing = this.refunds.get(request.idempotencyKey);
    const refundId = existing ?? `stub_refund_${randomUUID()}`;
    this.refunds.set(request.idempotencyKey, refundId);
    return { approved: true, refundId };
  }
}
