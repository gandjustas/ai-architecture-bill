import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/currency';
import { Actor, Clock, EventPublisher, IdGenerator } from '../../../shared/domain/ports';
import { assertPayableAmount } from '../../domain/minimumAmount';
import { Payment, PaymentMethod } from '../../domain/Payment';
import { PAYMENT_SUCCEEDED, PaymentSucceeded } from '../events';
import { OrderPort, PaymentMethodProcessor, PaymentRepository } from '../ports/ports';

export interface PayOrderCommand {
  orderId: string;
  method: PaymentMethod;
  /** Детали выбранного способа: данные карты или { payerEmail } для PayPal. */
  details: unknown;
}
export interface PaymentDto {
  id: string; orderId: string; amountKopecks: number; currency: Currency; method: PaymentMethod; status: string; payerRef: string;
}

export class PayOrder {
  private readonly processors: Map<PaymentMethod, PaymentMethodProcessor>;

  constructor(
    private payments: PaymentRepository, processors: PaymentMethodProcessor[], private orders: OrderPort,
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
  ) {
    this.processors = new Map(processors.map(p => [p.method, p]));
  }

  async execute(actor: Actor, cmd: PayOrderCommand): Promise<PaymentDto> {
    const processor = this.processors.get(cmd.method);
    if (!processor) throw new ValidationError(`Неподдерживаемый способ оплаты: ${cmd.method}`);

    const order = await this.orders.getOrderForPayment(cmd.orderId);
    if (order.userId !== actor.userId) throw new ForbiddenError('Можно оплачивать только свои заказы');
    if (!order.payable || (await this.payments.hasSucceededForOrder(order.orderId))) {
      throw new ConflictError('Заказ не ожидает оплаты');
    }

    assertPayableAmount(order.amountKopecks, order.currency);

    const now = this.clock.now();
    const result = await processor.process({
      amountKopecks: order.amountKopecks, currency: order.currency, reference: order.orderId, details: cmd.details, now,
    });

    const payment = Payment.create({
      id: this.ids.next(), orderId: order.orderId, userId: actor.userId,
      amountKopecks: order.amountKopecks, currency: order.currency, method: cmd.method,
      status: result.success ? 'succeeded' : 'failed', payerRef: result.payerRef,
      transactionId: result.success ? result.transactionId : null,
      failureReason: result.success ? null : result.reason, createdAt: now,
    });
    await this.payments.insert(payment);

    if (!result.success) throw new ValidationError(`Платёж отклонён: ${result.reason}`);

    const event: PaymentSucceeded = {
      type: PAYMENT_SUCCEEDED, occurredAt: now, orderId: order.orderId, paymentId: payment.id,
    };
    await this.events.publish(event);
    return { id: payment.id, orderId: payment.orderId, amountKopecks: payment.amountKopecks, currency: payment.currency,
      method: payment.method, status: payment.status, payerRef: payment.payerRef };
  }
}
