import { randomUUID } from 'crypto';
import {
  PayPalGateway,
  PayPalCreatePaymentInput,
  PayPalCreatePaymentResult,
  GatewayResult,
} from '../../contexts/payments/application/ports';

/**
 * Infrastructure: заглушка платёжного шлюза PayPal.
 * API намеренно отличается от карточного шлюза — двухшаговый процесс:
 *   1) createPayment — создаёт платёж во внешней системе и возвращает его id;
 *   2) capturePayment — захватывает средства по id платежа.
 *
 * Правила заглушки:
 *  - аккаунт «decline@paypal.test» — платёж отклоняется;
 *  - любой другой валидный email — успешный платёж.
 */
export class StubPayPalGateway implements PayPalGateway {
  private readonly decliningTestEmail = 'decline@paypal.test';
  /** Эмуляция «внешней системы»: созданные платежи хранятся в памяти. */
  private readonly payments = new Map<string, PayPalCreatePaymentInput>();

  async createPayment(input: PayPalCreatePaymentInput): Promise<PayPalCreatePaymentResult> {
    await this.delay();
    const id = randomUUID();
    this.payments.set(id, { ...input });
    return { id };
  }

  async capturePayment(paypalPaymentId: string): Promise<GatewayResult> {
    await this.delay();
    const payment = this.payments.get(paypalPaymentId);
    if (!payment) {
      return { success: false, reason: 'Платёж PayPal не найден' };
    }
    if (payment.payerEmail === this.decliningTestEmail) {
      return { success: false, reason: 'Платёж отклонён (тестовый аккаунт PayPal)' };
    }
    if (payment.amountKopecks <= 0) {
      return { success: false, reason: 'Некорректная сумма платежа' };
    }
    return { success: true };
  }

  private async delay(): Promise<void> {
    // Эмуляция сетевой задержки внешнего API.
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
