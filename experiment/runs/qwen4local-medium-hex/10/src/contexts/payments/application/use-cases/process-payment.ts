import { Payment, PaymentMethod } from '../../domain/payment';
import { PaymentRepository, PaymentGateway, PayPalGateway } from '../ports';
import { Currency } from '../../../../shared/currency';
import { Region } from '../../../../shared/region';
import { randomId } from '../../../../shared/ids';

export interface ProcessPaymentInput {
  orderId: string;
  amountKopecks: number;
  /** Валюта платежа — всегда валюта заказа. */
  currency: Currency;
  /** Регион доставки заказа — платёж наследует его. */
  region: Region;
  method: PaymentMethod;
  cardNumber?: string;
  paypalEmail?: string;
}

/**
 * Use case: проведение платежа.
 * Способ оплаты выбирает покупатель; дальше use case маршрутизирует запрос
 * к нужному порту шлюза (карточный — одношаговый, PayPal — двухшаговый).
 */
export class ProcessPayment {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      cardGateway: PaymentGateway;
      paypalGateway: PayPalGateway;
    }
  ) {}

  async execute(input: ProcessPaymentInput): Promise<Payment> {
    const payment = Payment.create({
      id: randomId(),
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      currency: input.currency,
      region: input.region,
      method: input.method,
      cardNumber: input.cardNumber,
      paypalEmail: input.paypalEmail,
    });

    const result =
      payment.method === 'card'
        ? await this.deps.cardGateway.charge({
            orderId: payment.orderId,
            amountKopecks: payment.amountKopecks,
            currency: payment.currency,
            // Полный номер карты в домене не храним — передаём его шлюзу из входных данных.
            cardNumber: input.cardNumber ?? '',
          })
        : await this.chargeByPayPal(payment);

    if (result.success) {
      payment.markSucceeded();
      // Сохраняем идентификатор операции провайдера — он нужен для возврата средств.
      if (result.transactionId) payment.attachExternalId(result.transactionId);
    } else {
      payment.markFailed();
    }

    await this.deps.payments.save(payment);
    return payment;
  }

  private async chargeByPayPal(payment: Payment) {
    // Двухшаговый API PayPal: сначала создаём платёж, затем захватываем средства.
    const created = await this.deps.paypalGateway.createPayment({
      amountKopecks: payment.amountKopecks,
      currency: payment.currency,
      payerEmail: payment.paypalEmail ?? '',
    });
    // Сохраняем идентификатор платежа у провайдера — он нужен для возврата.
    payment.attachExternalId(created.id);
    return this.deps.paypalGateway.capturePayment(created.id);
  }
}
