import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import { Card, type CardInput } from '../domain/Card';
import { Payment, resolvePaymentAmount } from '../domain/Payment';
import { PaymentDeclinedError, PaymentOrderNotFoundError } from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';
import type { OrdersPort, PaymentGateway, WalletGateway } from './ports';

/** Выбранный покупателем способ оплаты и его параметры. */
export type PaymentMethodInput = (
  | { method: 'card'; card: CardInput }
  | { method: 'paypal'; returnUrl?: string; cancelUrl?: string }
) & {
  /** Сумма платежа — часть оплаты заказа. Не указана — весь остаток. */
  amountKopecks?: number;
};

/**
 * Оплата заказа картой. Синхронная: заказ блокируется на время списания,
 * поэтому параллельные оплата/отмена/повторная оплата сериализуются.
 */
export class PayByCard {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly gateway: PaymentGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, orderId: string, cardInput: CardInput, requestedAmount?: number): Promise<PaymentDto> {
    const card = Card.create(cardInput, this.clock.now());

    const payment = await this.tx.run(async () => {
      // Блокировка заказа сериализует платежи по нему: остаток не может быть превышен параллельными частями.
      const order = await this.orders.lockOrderForPayment(orderId, actor);
      if (!order) throw new PaymentOrderNotFoundError(orderId);
      const amountKopecks = resolvePaymentAmount(order, requestedAmount);

      const paymentId = this.ids.next();
      const result = await this.gateway.charge({
        amountKopecks,
        currency: order.currency,
        card,
        description: `Order ${order.orderId}`,
        idempotencyKey: paymentId,
      });
      const payment = Payment.byCard({ id: paymentId, order, amountKopecks, payerId: actor.userId, card, result, now: this.clock.now() });
      await this.payments.save(payment);
      if (payment.succeeded) {
        await this.orders.recordPayment(order.orderId, payment.id, payment.amountKopecks);
      }
      return payment;
    });

    // Отказ фиксируется в истории платежей (транзакция уже закоммичена), заказ остаётся неоплаченным.
    if (!payment.succeeded) {
      throw new PaymentDeclinedError(payment.id, payment.failureReason ?? 'declined');
    }
    return toPaymentDto(payment);
  }
}

/**
 * Начало оплаты через PayPal: создаёт платёж у провайдера и возвращает
 * ссылку для подтверждения. Деньги списываются позже — в CompleteWalletPayment.
 */
export class StartPaypalPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly paypal: WalletGateway,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  execute(
    actor: Actor,
    orderId: string,
    options: { returnUrl?: string; cancelUrl?: string; amountKopecks?: number } = {},
  ): Promise<PaymentDto> {
    return this.tx.run(async () => {
      const order = await this.orders.lockOrderForPayment(orderId, actor);
      if (!order) throw new PaymentOrderNotFoundError(orderId);
      // Остаток проверяется здесь и ещё раз при capture: пока покупатель подтверждает PayPal, заказ могут доплатить.
      const amountKopecks = resolvePaymentAmount(order, options.amountKopecks);

      const paymentId = this.ids.next();
      const checkout = await this.paypal.createCheckout({
        amountKopecks,
        currency: order.currency,
        reference: order.orderId,
        description: `Order ${order.orderId}`,
        idempotencyKey: paymentId,
        returnUrl: options.returnUrl,
        cancelUrl: options.cancelUrl,
      });
      const payment = Payment.startPaypal({
        id: paymentId,
        order,
        amountKopecks,
        payerId: actor.userId,
        providerReference: checkout.providerReference,
        approvalUrl: checkout.approvalUrl,
        now: this.clock.now(),
      });
      await this.payments.save(payment);
      return toPaymentDto(payment);
    });
  }
}

/** Единая точка входа: покупатель выбирает способ оплаты. */
export class PayOrder {
  constructor(
    private readonly byCard: PayByCard,
    private readonly byPaypal: StartPaypalPayment,
  ) {}

  execute(actor: Actor, orderId: string, input: PaymentMethodInput): Promise<PaymentDto> {
    switch (input.method) {
      case 'card':
        return this.byCard.execute(actor, orderId, input.card, input.amountKopecks);
      case 'paypal':
        return this.byPaypal.execute(actor, orderId, {
          returnUrl: input.returnUrl,
          cancelUrl: input.cancelUrl,
          amountKopecks: input.amountKopecks,
        });
    }
  }
}
