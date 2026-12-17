import { randomUUID } from 'crypto';
import {
  PayPalGateway,
  PayPalCreatePaymentInput,
  PayPalCreatePaymentResult,
  GatewayResult,
} from '../../contexts/payments/application/ports';
import { isCurrency } from '../../shared/currency';

/**
 * Infrastructure: заглушка платёжного шлюза PayPal.
 * API намеренно отличается от карточного шлюза — многошаговый процесс:
 *   1) createPayment — создаёт платёж во внешней системе и возвращает его id;
 *   2) capturePayment — захватывает средства по id платежа;
 *   3) refundPayment — возвращает средства по id платежа.
 *
 * Правила заглушки:
 *  - аккаунт «decline@paypal.test» — платёж отклоняется;
 *  - любой другой валидный email — успешный платёж;
 *  - повторный возврат по тому же платежу отклоняется.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly decliningTestEmail = 'decline@paypal.test';
  /** Эмуляция «внешней системы»: созданные платежи хранятся в памяти. */
  private readonly payments = new Map<
    string,
    { input: PayPalCreatePaymentInput; refunded: boolean }
  >();

  async createPayment(input: PayPalCreatePaymentInput): Promise<PayPalCreatePaymentResult> {
    await this.delay();
    if (!isCurrency(input.currency)) {
      // Внешний API отклонил бы платёж с неподдерживаемой валютой.
      throw new Error(`Неподдерживаемая валюта: ${String(input.currency)}`);
    }
    const id = randomUUID();
    this.payments.set(id, { input: { ...input }, refunded: false });
    return { id };
  }

  async capturePayment(paypalPaymentId: string): Promise<GatewayResult> {
    await this.delay();
    const payment = this.payments.get(paypalPaymentId);
    if (!payment) {
      return { success: false, reason: 'Платёж PayPal не найден' };
    }
    if (payment.input.payerEmail === this.decliningTestEmail) {
      return { success: false, reason: 'Платёж отклонён (тестовый аккаунт PayPal)' };
    }
    if (payment.input.amountKopecks <= 0) {
      return { success: false, reason: 'Некорректная сумма платежа' };
    }
    return { success: true };
  }

  async refundPayment(paypalPaymentId: string, reason?: string): Promise<GatewayResult> {
    await this.delay();
    const payment = this.payments.get(paypalPaymentId);
    if (!payment) {
      return { success: false, reason: 'Платёж PayPal не найден' };
    }
    if (payment.refunded) {
      return { success: false, reason: 'Возврат по этому платежу уже выполнен' };
    }
    payment.refunded = true;
    // Причина возврата фиксируется «внешней системой» (в заглушке — только лог).
    console.log(`[PayPal] возврат по платежу ${paypalPaymentId}, причина: ${reason ?? 'не указана'}`);
    return { success: true };
  }

  private async delay(): Promise<void> {
    // Эмуляция сетевой задержки внешнего API.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
