import { randomUUID } from 'node:crypto';
import type { ChargeRequest, ChargeResult, PaymentGateway } from '../application/ports';

/** Тестовые карты, на которых заглушка отказывает в оплате. */
export const DECLINING_TEST_CARDS: Readonly<Record<string, string>> = {
  '4000000000000002': 'card_declined',
  '4000000000009995': 'insufficient_funds',
};

/**
 * Заглушка платёжного шлюза: одобряет любую валидную карту,
 * кроме тестовых «отказных». Идемпотентна по idempotencyKey.
 */
export class StubPaymentGateway implements PaymentGateway {
  private readonly processed = new Map<string, ChargeResult>();

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const previous = this.processed.get(request.idempotencyKey);
    if (previous) return previous;
    const declineReason = DECLINING_TEST_CARDS[request.card.number];
    const result: ChargeResult = declineReason
      ? { approved: false, reason: declineReason }
      : { approved: true, transactionId: `stub_${randomUUID()}` };
    this.processed.set(request.idempotencyKey, result);
    return result;
  }
}
