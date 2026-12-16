import { Actor, isAdmin } from '../../shared/domain/actor';
import { ConflictError, NotFoundError } from '../../shared/domain/errors';
import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { CardDetails, CardInput } from '../domain/card';
import { Payment, PaymentDeclinedError, PaymentMethod, PaymentStatus } from '../domain/payment';
import { PAYMENT_DECLINED, PAYMENT_SUCCEEDED, PaymentDeclinedEvent, PaymentSucceededEvent } from '../contracts';
import { CardPaymentGateway, OrdersGateway, OrderToPay, PaymentRepository, PayPalGateway } from './ports';

export interface PaymentView {
  id: string;
  orderId: string;
  method: PaymentMethod;
  amountKopecks: number;
  status: PaymentStatus;
  cardLast4: string | null;
  /** Для PayPal в статусе PENDING: куда отправить покупателя для подтверждения. */
  approvalUrl: string | null;
  failureReason: string | null;
  createdAt: string;
}

export function toPaymentView(payment: Payment): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    amountKopecks: payment.amount.kopecks,
    status: payment.status,
    cardLast4: payment.cardLast4,
    approvalUrl: payment.status === 'PENDING' ? payment.approvalUrl : null,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}

/**
 * Общие шаги любого способа оплаты: проверка заказа и фиксация результата.
 * Сами способы различаются только тем, как они общаются с провайдером.
 */
class PaymentLifecycle {
  constructor(
    private readonly orders: OrdersGateway,
    private readonly payments: PaymentRepository,
    private readonly events: EventPublisher,
    private readonly clock: Clock,
  ) {}

  /** Блокирует заказ и проверяет, что покупатель может его оплатить. */
  async lockPayableOrder(actor: Actor, orderId: string): Promise<OrderToPay> {
    const order = await this.orders.findOrderToPay(orderId);
    if (!order || order.customerId !== actor.userId) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    if (!order.awaitingPayment) {
      throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
    }
    return order;
  }

  async succeed(payment: Payment, transactionId: string): Promise<void> {
    const now = this.clock.now();
    payment.succeed(transactionId, now);
    await this.payments.save(payment);
    const event: PaymentSucceededEvent = {
      type: PAYMENT_SUCCEEDED,
      occurredAt: now,
      payload: {
        paymentId: payment.id,
        orderId: payment.orderId,
        customerId: payment.customerId,
        amountKopecks: payment.amount.kopecks,
        method: payment.method,
      },
    };
    await this.events.publish(event); // orders переведёт заказ в PAID в этой же транзакции
  }

  async decline(payment: Payment, reason: string): Promise<void> {
    const now = this.clock.now();
    payment.decline(reason, now);
    await this.payments.save(payment);
    const event: PaymentDeclinedEvent = {
      type: PAYMENT_DECLINED,
      occurredAt: now,
      payload: {
        paymentId: payment.id,
        orderId: payment.orderId,
        customerId: payment.customerId,
        amountKopecks: payment.amount.kopecks,
        method: payment.method,
        reason,
      },
    };
    await this.events.publish(event);
  }

  async cancel(payment: Payment, reason: string): Promise<void> {
    payment.cancel(reason, this.clock.now());
    await this.payments.save(payment);
  }
}

/** Отказ провайдера сохраняется в истории, а клиенту возвращается ошибка. */
function viewOrThrow(payment: Payment): PaymentView {
  if (payment.status === 'DECLINED') {
    throw new PaymentDeclinedError(payment.failureReason ?? 'причина не указана');
  }
  if (payment.status === 'CANCELLED') {
    throw new ConflictError(payment.failureReason ?? 'Платёж отменён', 'PAYMENT_CANCELLED');
  }
  return toPaymentView(payment);
}

// --- Оплата картой: одно синхронное списание ------------------------------

export class PayByCard {
  private readonly lifecycle: PaymentLifecycle;

  constructor(
    orders: OrdersGateway,
    private readonly gateway: CardPaymentGateway,
    payments: PaymentRepository,
    events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.lifecycle = new PaymentLifecycle(orders, payments, events, clock);
  }

  async execute(actor: Actor, orderId: string, cardInput: CardInput): Promise<PaymentView> {
    const card = CardDetails.create(cardInput, this.clock.now());

    const payment = await this.tx.run(async () => {
      const order = await this.lifecycle.lockPayableOrder(actor, orderId);
      const payment = Payment.startCard({
        id: this.ids.next(),
        orderId: order.orderId,
        customerId: order.customerId,
        amount: order.amount,
        cardLast4: card.last4,
        now: this.clock.now(),
      });
      const result = await this.gateway.charge({
        amount: order.amount,
        card,
        idempotencyKey: payment.id,
        description: `Оплата заказа ${order.orderId}`,
      });
      if (result.approved) {
        await this.lifecycle.succeed(payment, result.transactionId);
      } else {
        await this.lifecycle.decline(payment, result.reason);
      }
      return payment;
    });

    return viewOrThrow(payment);
  }
}

// --- Оплата через PayPal: создание → подтверждение покупателем → списание --

export interface PayPalRedirects {
  returnUrl: string;
  cancelUrl: string;
}

/** Шаг 1: создаёт платёж в PayPal и возвращает ссылку для подтверждения покупателем. */
export class StartPayPalPayment {
  private readonly lifecycle: PaymentLifecycle;

  constructor(
    orders: OrdersGateway,
    private readonly paypal: PayPalGateway,
    private readonly payments: PaymentRepository,
    events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {
    this.lifecycle = new PaymentLifecycle(orders, payments, events, clock);
  }

  async execute(actor: Actor, orderId: string, redirects: PayPalRedirects): Promise<PaymentView> {
    return this.tx.run(async () => {
      const order = await this.lifecycle.lockPayableOrder(actor, orderId);
      const paymentId = this.ids.next();
      const checkout = await this.paypal.createCheckout({
        amount: order.amount,
        reference: paymentId,
        description: `Оплата заказа ${order.orderId}`,
        returnUrl: redirects.returnUrl,
        cancelUrl: redirects.cancelUrl,
      });
      const payment = Payment.startPayPal({
        id: paymentId,
        orderId: order.orderId,
        customerId: order.customerId,
        amount: order.amount,
        providerReference: checkout.checkoutId,
        approvalUrl: checkout.approvalUrl,
        now: this.clock.now(),
      });
      await this.payments.save(payment);
      return toPaymentView(payment);
    });
  }
}

/** Шаг 2: после подтверждения в PayPal списывает деньги и закрывает заказ. */
export class CapturePayPalPayment {
  private readonly lifecycle: PaymentLifecycle;

  constructor(
    private readonly orders: OrdersGateway,
    private readonly paypal: PayPalGateway,
    private readonly payments: PaymentRepository,
    events: EventPublisher,
    private readonly tx: TransactionRunner,
    clock: Clock,
  ) {
    this.lifecycle = new PaymentLifecycle(orders, payments, events, clock);
  }

  async execute(actor: Actor, paymentId: string): Promise<PaymentView> {
    const payment = await this.tx.run(async () => {
      const found = await this.payments.findById(paymentId);
      if (!found || !found.isOwnedBy(actor.userId)) {
        throw new NotFoundError('Платёж не найден', 'PAYMENT_NOT_FOUND');
      }
      if (found.method !== 'PAYPAL') {
        throw new ConflictError('Платёж не является платежом PayPal', 'WRONG_PAYMENT_METHOD');
      }
      // Порядок блокировок как в остальных сценариях: сначала заказ, затем платёж.
      const order = await this.orders.findOrderToPay(found.orderId);
      const payment = await this.payments.findById(paymentId, { forUpdate: true });
      if (!payment) {
        throw new NotFoundError('Платёж не найден', 'PAYMENT_NOT_FOUND');
      }
      if (payment.status === 'SUCCEEDED') {
        return payment; // повторный вызов после успешного списания — идемпотентно
      }
      if (payment.status !== 'PENDING') {
        throw new ConflictError('Платёж уже завершён', 'PAYMENT_ALREADY_FINISHED');
      }
      if (!order || !order.awaitingPayment || !order.amount.equals(payment.amount)) {
        // Деньги ещё не списаны — просто прерываем платёж.
        await this.lifecycle.cancel(payment, 'Заказ больше не ожидает оплаты');
        return payment;
      }
      const result = await this.paypal.capture(payment.providerReference ?? '');
      if (result.completed) {
        await this.lifecycle.succeed(payment, result.transactionId);
      } else {
        await this.lifecycle.decline(payment, result.reason);
      }
      return payment;
    });

    return viewOrThrow(payment);
  }
}

// --- История платежей --------------------------------------------------------

export class ListOrderPayments {
  constructor(
    private readonly orders: OrdersGateway,
    private readonly payments: PaymentRepository,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<PaymentView[]> {
    const order = await this.orders.findOrderToPay(orderId);
    if (!order || (!isAdmin(actor) && order.customerId !== actor.userId)) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    return (await this.payments.listByOrder(orderId)).map(toPaymentView);
  }
}
