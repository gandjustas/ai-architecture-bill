import { CardPaymentGateway, ChargeRequest, ChargeResult } from '../application/ports';

/**
 * Заглушка платёжного шлюза: внешних вызовов не делает.
 * Тестовые карты: 4000000000000002 - отказ банка, 4000000000009995 - недостаточно средств,
 * 4000000000000119 - ошибка шлюза; все остальные (например 4242424242424242) одобряются.
 */
export class StubCardGateway implements CardPaymentGateway {
  async charge(request: ChargeRequest): Promise<ChargeResult> {
    switch (request.card.number) {
      case '4000000000000002':
        return { approved: false, reason: 'Card declined by the issuer' };
      case '4000000000009995':
        return { approved: false, reason: 'Insufficient funds' };
      case '4000000000000119':
        throw new Error('Stub gateway failure');
      default:
        return { approved: true, transactionId: `stub_${request.paymentId}` };
    }
  }
}
