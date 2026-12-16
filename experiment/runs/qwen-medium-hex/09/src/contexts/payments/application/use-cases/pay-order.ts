import { ConflictError, ForbiddenError } from '../../../../shared/domain/errors';
import {
  assertMinimumPaymentAmount,
  assertValidCard,
  CardDetails,
  Payment,
  successfulPaidAmount,
} from '../../domain/payment';
import { PaymentRecorder } from '../payment-recorder';
import { OrdersPort } from '../ports/orders-port';
import { PaymentGateway } from '../ports/payment-gateway';
import { PaymentRepository } from '../ports/payment-repository';

export interface PayOrderByCardInput {
  orderId: string;
  userId: string;
  amountKopecks: number;
  card: CardDetails;
}

export class PayOrderByCard {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository,
    private readonly gateway: PaymentGateway,
    private readonly recorder: PaymentRecorder
  ) {}

  async execute(input: PayOrderByCardInput): Promise<Payment> {
    assertValidCard(input.card);

    const order = await this.orders.getOrderForPayment(input.orderId);
    if (order.userId !== input.userId) {
      throw new ForbiddenError('You can only pay your own orders');
    }
    if (order.status !== 'pending_payment') {
      throw new ConflictError(`Order is already ${order.status}`);
    }
    assertMinimumPaymentAmount(order.totalKopecks, order.currency);

    const paid = successfulPaidAmount(await this.payments.listByOrder(order.id));
    const remaining = order.totalKopecks - paid;
    if (input.amountKopecks > remaining) {
      throw new ConflictError(
        `Payment exceeds the remaining amount of ${remaining} kopecks, overpayment is not allowed`
      );
    }

    const charge = await this.gateway.charge({
      amountKopecks: input.amountKopecks,
      currency: order.currency,
      card: input.card,
    });
    return this.recorder.record({
      orderId: order.id,
      amountKopecks: input.amountKopecks,
      currency: order.currency,
      method: 'card',
      providerReference: charge.transactionId ?? null,
      approved: charge.approved,
      orderFullyPaid: charge.approved && input.amountKopecks >= remaining,
    });
  }
}
