import { randomUUID } from 'node:crypto';
import { CardChargeRequest, CardChargeResult, CardPaymentGateway } from '../application/ports';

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
}
