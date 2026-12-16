import { NotFoundError, ValidationError } from '../../shared/kernel/errors';
import { Clock, EventBus, IdGenerator } from '../../shared/kernel/ports';
import { Currency } from '../../shared/kernel/money';
import { Principal, can, canInRegion } from '../../shared/kernel/principal';
import { Region } from '../../shared/kernel/region';
import { Payment, PaymentStatus } from '../domain/Payment';
import { PaymentMethod, PaymentMethodInput, createInstrument } from '../domain/PaymentInstrument';
import { PAYMENT_FAILED, PAYMENT_SUCCEEDED, PaymentFailed, PaymentSucceeded } from '../public-events';
import { ChargeResult, OrderPaymentPort, PaymentProcessor, PaymentRepository } from './ports';

export interface PaymentView {
  id: string;
  orderId: string;
  /** Регион заказа, по которому проведён платёж. */
  region: Region;
  amountKopecks: number;
  currency: Currency;
  method: PaymentMethod;
  payerReference: string;
  status: PaymentStatus;
  /** Сколько по этому платежу уже возвращено покупателю. */
  refundedKopecks: number;
  failureReason: string | null;
}

export function toPaymentView(payment: Payment): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    region: payment.region,
    amountKopecks: payment.amountKopecks,
    currency: payment.currency,
    method: payment.method,
    payerReference: payment.payerReference,
    status: payment.status,
    refundedKopecks: payment.refundedKopecks,
    failureReason: payment.failureReason,
  };
}

/**
 * Оплата заказа (целиком или его частью) выбранным покупателем способом (карта или PayPal).
 * Заказ можно оплачивать несколькими платежами, в том числе разными способами: каждый платёж - отдельный вызов.
 * 1) валидируем данные способа оплаты; 2) просим orders зарезервировать сумму под платёж (orders сам считает остаток
 * и отклоняет переплату); 3) проводим платёж через процессор выбранного способа; 4) сохраняем платёж и публикуем
 * событие, по которому orders добавит сумму к оплаченной и переведёт заказ в PAID, когда оплачено не меньше
 * суммы заказа (или освободит резерв, если платёж отклонён).
 */
export class PayOrder {
  private readonly processors: Map<PaymentMethod, PaymentProcessor>;

  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrderPaymentPort,
    processors: PaymentProcessor[],
    private readonly events: EventBus,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.processors = new Map(processors.map((p) => [p.method, p] as const));
  }

  /** amountKopecks - сумма этого платежа; не задана - платится весь оставшийся остаток заказа. */
  async execute(
    principal: Principal,
    input: { orderId: string; amountKopecks?: number } & PaymentMethodInput,
  ): Promise<PaymentView> {
    const processor = this.processors.get(input.method);
    if (!processor) throw new ValidationError(`payment method "${input.method}" is not supported`);

    const instrument = createInstrument(input, this.clock.now());
    // Валюта берётся из заказа; сумму платежа проверяет заказ (не больше остатка), по умолчанию - весь остаток
    const { amountKopecks, currency, region } = await this.orders.beginPayment(
      input.orderId,
      principal.userId,
      input.amountKopecks,
    );

    const payment = Payment.initiate({
      id: this.ids.next(),
      orderId: input.orderId,
      customerId: principal.userId,
      region,
      amountKopecks,
      currency,
      method: instrument.method,
      payerReference: instrument.reference,
      createdAt: this.clock.now(),
    });
    await this.payments.save(payment);

    let result: ChargeResult;
    try {
      result = await processor.process({ paymentId: payment.id, amountKopecks, currency, instrument });
    } catch {
      result = { approved: false, reason: 'Payment provider is unavailable' };
    }

    const now = this.clock.now();
    if (result.approved) {
      payment.succeed(result.transactionId, now);
      await this.payments.save(payment);
      const event: PaymentSucceeded = {
        type: PAYMENT_SUCCEEDED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        amountKopecks,
        currency,
      };
      await this.events.publish(event);
    } else {
      payment.fail(result.reason, now);
      await this.payments.save(payment);
      const event: PaymentFailed = {
        type: PAYMENT_FAILED,
        occurredAt: now,
        paymentId: payment.id,
        orderId: payment.orderId,
        amountKopecks,
        reason: result.reason,
      };
      await this.events.publish(event);
    }
    return toPaymentView(payment);
  }
}

/**
 * Просмотр платежа: владелец или сотрудник с правом payments:view-all (поддержка, администратор) - но сотрудник
 * только по заказам своего региона. Чужой платёж остальным не раскрываем - для них он «не найден».
 */
export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentView> {
    const payment = await this.payments.findById(paymentId);
    if (
      !payment ||
      (payment.customerId !== principal.userId && !canInRegion(principal, 'payments:view-all', payment.region))
    ) {
      throw new NotFoundError('Payment not found');
    }
    return toPaymentView(payment);
  }
}

/**
 * Список платежей: покупатель видит свои. Поддержка и администратор - платежи по заказам своего региона
 * (плюс свои собственные); сотрудник без региона видит только свои. Можно отфильтровать по заказу.
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(principal: Principal, filter: { orderId?: string } = {}): Promise<PaymentView[]> {
    const own = await this.payments.list({ customerId: principal.userId, orderId: filter.orderId });
    if (!can(principal, 'payments:view-all') || principal.region === null) return own.map(toPaymentView);

    const ofRegion = await this.payments.list({ region: principal.region, orderId: filter.orderId });
    const byId = new Map([...own, ...ofRegion].map((payment) => [payment.id, payment] as const));
    return [...byId.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id))
      .map(toPaymentView);
  }
}
