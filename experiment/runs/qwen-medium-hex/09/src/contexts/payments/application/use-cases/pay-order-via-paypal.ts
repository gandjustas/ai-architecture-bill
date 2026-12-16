import { ConflictError, ForbiddenError } from '../../../../shared/domain/errors';
import { toMajorUnits } from '../../../../shared/domain/money';
import {
  assertMinimumPaymentAmount,
  assertValidPayPalAccount,
  Payment,
  successfulPaidAmount,
} from '../../domain/payment';
import { PaymentRecorder } from '../payment-recorder';
import { OrdersPort } from '../ports/orders-port';
import { PaymentRepository } from '../ports/payment-repository';
import { PayPalGateway } from '../ports/paypal-gateway';

export interface PayOrderViaPayPalInput {
  orderId: string;
  userId: string;
  amountKopecks: number;
  payerAccount: string;
}

export class PayOrderViaPayPal {
  constructor(
    private readonly orders: OrdersPort,
    private readonly payments: PaymentRepository,
    private readonly paypal: PayPalGateway,
    private readonly recorder: PaymentRecorder
  ) {}

  async execute(input: PayOrderViaPayPalInput): Promise<Payment> {
    assertValidPayPalAccount(input.payerAccount);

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

    const created = await this.paypal.createPayment({
      amount: toMajorUnits(input.amountKopecks),
      currency: order.currency,
      description: `Order ${order.id}`,
    });
    const execution = await this.paypal.executePayment(
      created.paypalPaymentId,
      input.payerAccount
    );
    return this.recorder.record({
      orderId: order.id,
      amountKopecks: input.amountKopecks,
      currency: order.currency,
      method: 'paypal',
      providerReference: execution.saleId ?? null,
      approved: execution.approved,
      orderFullyPaid: execution.approved && input.amountKopecks >= remaining,
    });
  }
}
