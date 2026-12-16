import type { Principal } from '../../shared/application/Principal';
import type { Clock, EventPublisher, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Money } from '../../shared/domain/Money';
import { CardDetails, type CardInput } from '../domain/CardDetails';
import { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { lockPayableOrder, paymentAmountFor, publishPaymentSucceeded } from './common';
import { toPaymentDto, type PaymentDto } from './dto';
import type { CardPaymentGateway, OrderGateway, PayableOrder, PayPalGateway } from './ports';

/** Способ оплаты, выбранный покупателем. */
export type PaymentMethodInput =
  | { readonly type: 'card'; readonly card: CardInput }
  | { readonly type: 'paypal' };

export interface PayPalRedirectUrls {
  readonly returnUrl: string;
  readonly cancelUrl: string;
}

export interface PayOrderDeps {
  readonly orders: OrderGateway;
  readonly payments: PaymentRepository;
  readonly cardGateway: CardPaymentGateway;
  readonly payPalGateway: PayPalGateway;
  readonly payPalUrls: PayPalRedirectUrls;
  readonly events: EventPublisher;
  readonly tx: TransactionManager;
  readonly ids: IdGenerator;
  readonly clock: Clock;
}

/**
 * Оплата заказа владельцем выбранным способом. Заказ можно оплачивать частями, несколькими
 * платежами и разными способами: покупатель указывает сумму платежа (amountMinor), а если не указал —
 * платит весь неоплаченный остаток. Сумма должна быть больше нуля и не больше остатка (переплата запрещена).
 * Валюта платежа — валюта заказа, конвертации нет.
 *
 * Карта: списание одним вызовом шлюза. Успех публикует PaymentSucceeded, контекст orders
 * в той же транзакции засчитывает платёж и, если заказ оплачен полностью, переводит его в «оплачен»;
 * отказ сохраняется для истории.
 *
 * PayPal: создаётся checkout в PayPal, платёж сохраняется в статусе pending, покупателю
 * возвращается ссылка для подтверждения. Деньги списываются позже в CapturePayPalPayment, и там же
 * остаток проверяется ещё раз: пока покупатель подтверждал оплату, заказ могли доплатить другим способом.
 * Незавершённый PayPal-платёж остаток не резервирует, чтобы брошенный checkout не блокировал оплату.
 *
 * Компромисс: вызовы провайдеров идут внутри транзакции с заблокированным заказом.
 * Для заглушек это приемлемо; с реальными провайдерами используются ключи
 * идемпотентности и сверка на случай отката транзакции после успешного списания.
 */
export class PayOrder {
  constructor(private readonly deps: PayOrderDeps) {}

  async execute(
    principal: Principal,
    input: { orderId: string; method: PaymentMethodInput; amountMinor?: number },
  ): Promise<PaymentDto> {
    // Реквизиты карты проверяем до открытия транзакции.
    const card = input.method.type === 'card' ? CardDetails.create(input.method.card, this.deps.clock.now()) : null;

    return this.deps.tx.runInTransaction(async () => {
      const order = await lockPayableOrder(this.deps.orders, principal, input.orderId);
      const amount = paymentAmountFor(order, input.amountMinor);
      const payment = card ? await this.payByCard(order, amount, card) : await this.startPayPal(order, amount);
      return toPaymentDto(payment);
    });
  }

  private async payByCard(order: PayableOrder, amount: Money, card: CardDetails): Promise<Payment> {
    const { payments, cardGateway, events, ids, clock } = this.deps;
    const payment = Payment.initiate({
      id: ids.newId(),
      orderId: order.orderId,
      customerId: order.customerId,
      orderRegion: order.deliveryRegion,
      amount,
      instrument: { method: 'card', brand: card.brand, last4: card.last4 },
      now: clock.now(),
    });

    const result = await cardGateway.charge({
      idempotencyKey: payment.id,
      amountMinor: payment.amount.amountMinor,
      currency: payment.currency,
      card,
      description: `Order ${order.orderId}`,
    });
    const now = clock.now();

    if (result.status === 'declined') {
      payment.decline(result.reason, now);
      await payments.add(payment);
      return payment;
    }
    payment.complete(result.transactionId, now);
    await payments.add(payment);
    await publishPaymentSucceeded(events, payment, now);
    return payment;
  }

  private async startPayPal(order: PayableOrder, amount: Money): Promise<Payment> {
    const { payments, payPalGateway, payPalUrls, ids, clock } = this.deps;
    const paymentId = ids.newId();
    const checkout = await payPalGateway.createCheckout({
      paymentId,
      amountMinor: amount.amountMinor,
      currency: amount.currency,
      description: `Order ${order.orderId}`,
      returnUrl: payPalUrls.returnUrl,
      cancelUrl: payPalUrls.cancelUrl,
    });
    const payment = Payment.initiate({
      id: paymentId,
      orderId: order.orderId,
      customerId: order.customerId,
      orderRegion: order.deliveryRegion,
      amount,
      instrument: { method: 'paypal', checkoutId: checkout.checkoutId, approvalUrl: checkout.approvalUrl, payerEmail: null },
      now: clock.now(),
    });
    await payments.add(payment);
    return payment;
  }
}
