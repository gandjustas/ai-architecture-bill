import { Payment } from '../../domain/payment';
import { PaymentRepository, PaymentGateway } from '../ports';
import { randomId } from '../../../../shared/ids';

export interface ProcessPaymentInput {
  orderId: string;
  amountKopecks: number;
  cardNumber: string;
}

/**
 * Use case: проведение платежа через внешний шлюз (порт).
 * Контекст payments изолирован: получает только явные данные о платеже.
 */
export class ProcessPayment {
  constructor(
    private readonly deps: {
      payments: PaymentRepository;
      gateway: PaymentGateway;
    }
  ) {}

  async execute(input: ProcessPaymentInput): Promise<Payment> {
    const payment = Payment.create({
      id: randomId(),
      orderId: input.orderId,
      amountKopecks: input.amountKopecks,
      cardNumber: input.cardNumber,
    });

    const result = await this.deps.gateway.charge({
      orderId: payment.orderId,
      amountKopecks: payment.amountKopecks,
      cardNumber: input.cardNumber,
    });

    if (result.success) payment.markSucceeded();
    else payment.markFailed();

    await this.deps.payments.save(payment);
    return payment;
  }
}
