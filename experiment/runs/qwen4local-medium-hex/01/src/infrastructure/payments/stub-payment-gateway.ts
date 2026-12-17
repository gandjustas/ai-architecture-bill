import { PaymentGateway, GatewayChargeInput, GatewayChargeResult } from '../../contexts/payments/application/ports';

/**
 * Infrastructure: заглушка платёжного шлюза.
 * Не обращается ни к каким внешним системам, эмулирует задержку и правила:
 *  - карта из 16 цифр, кроме тестовой «4000000000000002», считается успешной;
 *  - прочие номера отклоняются.
 */
export class StubPaymentGateway implements PaymentGateway {
  private readonly decliningTestCard = '4000000000000002';

  async charge(input: GatewayChargeInput): Promise<GatewayChargeResult> {
    // Эмуляция сетевой задержки шлюза.
    await new Promise((resolve) => setTimeout(resolve, 100));

    const digits = String(input.cardNumber ?? '').replace(/\D+/g, '');
    if (digits.length !== 16) {
      return { success: false, reason: 'Некорректный номер карты' };
    }
    if (digits === this.decliningTestCard) {
      return { success: false, reason: 'Карта отклонена (тестовая карта отказа)' };
    }
    if (input.amountKopecks <= 0) {
      return { success: false, reason: 'Некорректная сумма платежа' };
    }
    return { success: true };
  }
}
