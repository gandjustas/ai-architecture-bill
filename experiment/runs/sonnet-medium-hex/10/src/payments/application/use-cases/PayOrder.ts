import { Currency } from '../../../shared/domain/currency';
import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/domain/errors';
import { Actor, Clock, EventPublisher, IdGenerator, TransactionManager } from '../../../shared/domain/ports';
import { assertPayableAmount } from '../../domain/minimumAmount';
import { Payment, PaymentMethod } from '../../domain/Payment';
import { PAYMENT_SUCCEEDED, PaymentSucceeded } from '../events';
import { OrderPort, PaymentMethodProcessor, PaymentRepository } from '../ports/ports';

export interface PayOrderCommand {
  orderId: string;
  method: PaymentMethod;
  /** Детали выбранного способа: данные карты или { payerEmail } для PayPal. */
  details: unknown;
  /** Сумма этого платежа (часть заказа); по умолчанию - весь остаток к оплате. */
  amountKopecks?: number;
}
export interface PaymentDto {
  id: string; orderId: string; amountKopecks: number; currency: Currency; method: PaymentMethod;
  status: string; payerRef: string;
  /** Сколько ещё осталось оплатить по заказу после этого платежа. */
  remainingKopecks: number;
  orderFullyPaid: boolean;
}

/**
 * Оплата заказа целиком или частями (несколько платежей, в том числе разными способами).
 * Заказ считается оплаченным, когда сумма успешных платежей >= суммы заказа; переплата запрещена.
 * Платежи по одному заказу сериализуются блокировкой, чтобы параллельные запросы не привели к переплате.
 */
export class PayOrder {
  private readonly processors: Map<PaymentMethod, PaymentMethodProcessor>;

  constructor(
    private payments: PaymentRepository, processors: PaymentMethodProcessor[], private orders: OrderPort,
    private events: EventPublisher, private ids: IdGenerator, private clock: Clock,
    private tx: TransactionManager,
  ) {
    this.processors = new Map(processors.map(p => [p.method, p]));
  }

  async execute(actor: Actor, cmd: PayOrderCommand): Promise<PaymentDto> {
    const processor = this.processors.get(cmd.method);
    if (!processor) throw new ValidationError(`Неподдерживаемый способ оплаты: ${cmd.method}`);

    const outcome = await this.tx.run(async () => {
      await this.payments.lockOrder(cmd.orderId);

      const order = await this.orders.getOrderForPayment(cmd.orderId);
      if (order.userId !== actor.userId) throw new ForbiddenError('Можно оплачивать только свои заказы');
      if (!order.payable) throw new ConflictError('Заказ не ожидает оплаты');
      assertPayableAmount(order.amountKopecks, order.currency);

      const alreadyPaid = await this.payments.sumSucceededForOrder(order.orderId);
      const remaining = order.amountKopecks - alreadyPaid;
      if (remaining <= 0) throw new ConflictError('Заказ уже полностью оплачен');

      const amount = cmd.amountKopecks ?? remaining;
      if (!Number.isSafeInteger(amount) || amount <= 0) {
        throw new ValidationError('amountKopecks: ожидается положительное целое число');
      }
      if (amount > remaining) {
        throw new ConflictError(`Переплата запрещена: осталось оплатить ${remaining} (в минорных единицах ${order.currency})`);
      }

      const now = this.clock.now();
      const result = await processor.process({
        amountKopecks: amount, currency: order.currency, reference: order.orderId, details: cmd.details, now,
      });
      const payment = Payment.create({
        id: this.ids.next(), orderId: order.orderId, userId: actor.userId,
        amountKopecks: amount, currency: order.currency, orderRegion: order.region, method: cmd.method,
        status: result.success ? 'succeeded' : 'failed', payerRef: result.payerRef,
        transactionId: result.success ? result.transactionId : null,
        failureReason: result.success ? null : result.reason, createdAt: now,
      });
      await this.payments.insert(payment);
      return { payment, result, now, remainingAfter: result.success ? remaining - amount : remaining };
    });

    // Неудачная попытка уже сохранена (транзакция зафиксирована), ошибку отдаём после.
    if (!outcome.result.success) throw new ValidationError(`Платёж отклонён: ${outcome.result.reason}`);

    const fullyPaid = outcome.remainingAfter === 0;
    if (fullyPaid) {
      const event: PaymentSucceeded = {
        type: PAYMENT_SUCCEEDED, occurredAt: outcome.now, orderId: outcome.payment.orderId,
        paymentId: outcome.payment.id,
      };
      await this.events.publish(event); // orders переведёт заказ в paid
    }
    const p = outcome.payment;
    return {
      id: p.id, orderId: p.orderId, amountKopecks: p.amountKopecks, currency: p.currency, method: p.method,
      status: p.status, payerRef: p.payerRef, remainingKopecks: outcome.remainingAfter, orderFullyPaid: fullyPaid,
    };
  }
}
