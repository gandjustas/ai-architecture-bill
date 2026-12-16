import { Actor, canInRegion } from '../../shared/domain/actor';
import { Region } from '../../shared/domain/region';
import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/domain/errors';
import { Money, MoneyDto } from '../../shared/domain/money';
import { EventPublisher } from '../../shared/application/events';
import { Clock, IdGenerator, TransactionRunner } from '../../shared/application/ports';
import { CardDetails, CardInput } from '../domain/card';
import { Payment, PaymentDeclinedError, PaymentMethod, PaymentStatus } from '../domain/payment';
import { Refund, RefundFailedError } from '../domain/refund';
import { assertPayableAmount } from '../domain/minimumPaymentPolicy';
import { resolvePaymentAmount } from '../domain/paymentAmountPolicy';
import {
  PAYMENT_DECLINED,
  PAYMENT_REFUNDED,
  PAYMENT_SUCCEEDED,
  PaymentDeclinedEvent,
  PaymentRefundedEvent,
  PaymentSucceededEvent,
} from '../contracts';
import {
  CardPaymentGateway,
  OrdersGateway,
  OrderToPay,
  PaymentRepository,
  PayPalGateway,
  RefundRepository,
} from './ports';

export interface PaymentView {
  id: string;
  orderId: string;
  method: PaymentMethod;
  /** Сумма в валюте заказа. */
  amount: MoneyDto;
  status: PaymentStatus;
  cardLast4: string | null;
  /** Для PayPal в статусе PENDING: куда отправить покупателя для подтверждения. */
  approvalUrl: string | null;
  failureReason: string | null;
  /** Сколько по платежу уже возвращено (возвратов может быть несколько). */
  refundedAmount: MoneyDto;
  createdAt: string;
}

export function toPaymentView(payment: Payment): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    amount: payment.amount.toDto(),
    status: payment.status,
    cardLast4: payment.cardLast4,
    approvalUrl: payment.status === 'PENDING' ? payment.approvalUrl : null,
    failureReason: payment.failureReason,
    refundedAmount: payment.refundedAmount.toDto(),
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

  /**
   * Блокирует заказ, проверяет, что покупатель может его оплатить, и определяет сумму
   * этого платежа (часть или весь остаток). Всё — до обращения к провайдеру.
   */
  async lockPayableOrder(
    actor: Actor,
    orderId: string,
    requestedAmount: MoneyDto | undefined,
  ): Promise<{ order: OrderToPay; amount: Money }> {
    const order = await this.orders.findOrderToPay(orderId);
    if (!order || order.customerId !== actor.userId) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    if (!order.awaitingPayment) {
      throw new ConflictError('Заказ не ожидает оплаты', 'ORDER_NOT_PAYABLE');
    }
    // Минимальная сумма относится к заказу (после скидки), а не к отдельной части оплаты.
    assertPayableAmount(order.amount);
    // Сумма части: по умолчанию весь остаток; больше остатка — переплата, запрещено.
    const amount = resolvePaymentAmount(order.outstanding, requestedAmount);
    return { order, amount };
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
        amount: payment.amount.toDto(),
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
        amount: payment.amount.toDto(),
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

  /** amount — часть оплаты; не указана → весь остаток к оплате. */
  async execute(actor: Actor, orderId: string, cardInput: CardInput, amount?: MoneyDto): Promise<PaymentView> {
    const card = CardDetails.create(cardInput, this.clock.now());

    const payment = await this.tx.run(async () => {
      const { order, amount: part } = await this.lifecycle.lockPayableOrder(actor, orderId, amount);
      const payment = Payment.startCard({
        id: this.ids.next(),
        orderId: order.orderId,
        customerId: order.customerId,
        amount: part,
        cardLast4: card.last4,
        now: this.clock.now(),
      });
      const result = await this.gateway.charge({
        amount: part,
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

  /** amount — часть оплаты; не указана → весь остаток к оплате. */
  async execute(actor: Actor, orderId: string, redirects: PayPalRedirects, amount?: MoneyDto): Promise<PaymentView> {
    return this.tx.run(async () => {
      const { order, amount: part } = await this.lifecycle.lockPayableOrder(actor, orderId, amount);
      const paymentId = this.ids.next();
      const checkout = await this.paypal.createCheckout({
        amount: part,
        reference: paymentId,
        description: `Оплата заказа ${order.orderId}`,
        returnUrl: redirects.returnUrl,
        cancelUrl: redirects.cancelUrl,
      });
      const payment = Payment.startPayPal({
        id: paymentId,
        orderId: order.orderId,
        customerId: order.customerId,
        amount: part,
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
      if (!order || !order.awaitingPayment) {
        // Деньги ещё не списаны — просто прерываем платёж.
        await this.lifecycle.cancel(payment, 'Заказ больше не ожидает оплаты');
        return payment;
      }
      // Пока покупатель подтверждал PayPal, часть заказа могли оплатить другим платежом:
      // если этот платёж теперь больше остатка, списание дало бы переплату — прерываем.
      if (order.outstanding.isLessThan(payment.amount)) {
        await this.lifecycle.cancel(payment, 'Сумма платежа больше остатка к оплате заказа');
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

// --- Возврат денег: при отмене заказа и при возврате части позиций ----------

/** Ключ идемпотентности возврата при отмене заказа. */
export const cancellationRefundKey = (orderId: string, paymentId: string): string => `cancel:${orderId}:${paymentId}`;
/** Ключ идемпотентности возврата за возвращённые позиции. */
export const itemsReturnRefundKey = (returnId: string, paymentId: string): string => `return:${returnId}:${paymentId}`;

export interface RefundCommand {
  orderId: string;
  paymentId: string;
  /** Сумма возврата в валюте заказа: больше нуля и не больше невозвращённого остатка платежа. */
  amount: MoneyDto;
  /** Ключ идемпотентности: повтор с тем же ключом не возвращает деньги второй раз. */
  requestKey: string;
  reason: string;
  /**
   * Кто инициировал возврат: сам плательщик (отмена своего заказа) или роль с правом
   * payments.refund из региона доставки заказа.
   */
  initiatedBy: Actor;
  /** Регион доставки заказа (из события orders.OrderCancelled / OrderItemsReturned). */
  orderRegion: Region;
}

export interface RefundView {
  id: string;
  paymentId: string;
  orderId: string;
  method: PaymentMethod;
  amount: MoneyDto;
  reason: string;
  createdAt: string;
}

function toRefundView(refund: Refund): RefundView {
  return {
    id: refund.id,
    paymentId: refund.paymentId,
    orderId: refund.orderId,
    method: refund.method,
    amount: refund.amount.toDto(),
    reason: refund.reason,
    createdAt: refund.createdAt.toISOString(),
  };
}

/**
 * Возвращает деньги (всю сумму платежа или её часть) через того же провайдера, которым
 * был оплачен платёж. Вызывается обработчиками событий orders.OrderCancelled и
 * orders.OrderItemsReturned в их транзакции: если провайдер отказал, бросается
 * RefundFailedError и отмена заказа / возврат позиций откатывается.
 */
export class RefundPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly card: CardPaymentGateway,
    private readonly paypal: PayPalGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionRunner,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(command: RefundCommand): Promise<RefundView | null> {
    return this.tx.run(async () => {
      const payment = await this.payments.findById(command.paymentId, { forUpdate: true });
      if (!payment || payment.orderId !== command.orderId) {
        throw new NotFoundError('Платёж для возврата не найден', 'PAYMENT_NOT_FOUND');
      }
      // Поддержка видит платежи, но вернуть деньги может только плательщик (отменяя свой заказ)
      // или роль с правом payments.refund (менеджер, администратор) своего региона.
      const initiator = command.initiatedBy;
      if (
        payment.customerId !== initiator.userId &&
        !canInRegion(initiator, 'payments.refund', command.orderRegion)
      ) {
        throw new ForbiddenError('Недостаточно прав для возврата платежа', 'FORBIDDEN_PAYMENTS_REFUND');
      }
      // Повторная доставка того же события — возврат уже выполнен, второй раз деньги не уходят.
      const existing = await this.refunds.findByRequestKey(command.requestKey);
      if (existing) {
        return toRefundView(existing);
      }
      if (payment.status !== 'SUCCEEDED' || !payment.providerTransactionId) {
        throw new ConflictError('Вернуть можно только успешный платёж', 'PAYMENT_NOT_REFUNDABLE');
      }
      // Возврат — в валюте платежа (= валюта заказа), больше нуля и не больше
      // невозвращённого остатка платежа (возвратов по платежу может быть несколько).
      const amount = Money.fromDto(command.amount);
      if (amount.currency !== payment.amount.currency || amount.amountMinor <= 0) {
        throw new ConflictError('Сумма или валюта возврата не подходит к платежу', 'REFUND_AMOUNT_MISMATCH');
      }
      if (payment.refundableAmount.isLessThan(amount)) {
        throw new ConflictError('Сумма возврата больше невозвращённого остатка платежа', 'REFUND_EXCEEDS_PAYMENT');
      }

      const refundId = this.ids.next();
      const request = {
        transactionId: payment.providerTransactionId,
        amount,
        // Ключ запроса стабилен между повторами — провайдер не вернёт деньги дважды.
        idempotencyKey: command.requestKey,
        reason: command.reason,
      };
      const result = payment.method === 'CARD' ? await this.card.refund(request) : await this.paypal.refund(request);
      if (!result.approved) {
        throw new RefundFailedError(result.reason);
      }

      const now = this.clock.now();
      const refund = Refund.forPayment({
        id: refundId,
        payment,
        amount,
        requestKey: command.requestKey,
        providerRefundId: result.refundId,
        reason: command.reason,
        now,
      });
      await this.payments.save(payment);
      await this.refunds.save(refund);

      const event: PaymentRefundedEvent = {
        type: PAYMENT_REFUNDED,
        occurredAt: now,
        payload: {
          refundId: refund.id,
          paymentId: payment.id,
          orderId: payment.orderId,
          customerId: payment.customerId,
          amount: refund.amount.toDto(),
          method: refund.method,
          reason: refund.reason,
        },
      };
      await this.events.publish(event);
      return toRefundView(refund);
    });
  }
}

/**
 * Платежи и возвраты заказа видит покупатель-владелец, а из персонала — роль с правом
 * payments.view_any (поддержка, администратор) того же региона, что и регион доставки заказа.
 */
function canSeePaymentsOf(actor: Actor, order: OrderToPay): boolean {
  return order.customerId === actor.userId || canInRegion(actor, 'payments.view_any', order.deliveryRegion);
}

export class ListOrderRefunds {
  constructor(
    private readonly orders: OrdersGateway,
    private readonly refunds: RefundRepository,
  ) {}

  async execute(actor: Actor, orderId: string): Promise<RefundView[]> {
    const order = await this.orders.findOrderToPay(orderId);
    if (!order || !canSeePaymentsOf(actor, order)) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    return (await this.refunds.listByOrder(orderId)).map(toRefundView);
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
    if (!order || !canSeePaymentsOf(actor, order)) {
      throw new NotFoundError('Заказ не найден', 'ORDER_NOT_FOUND');
    }
    return (await this.payments.listByOrder(orderId)).map(toPaymentView);
  }
}
