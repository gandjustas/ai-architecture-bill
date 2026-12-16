import type { Clock, EventPublisher, TransactionManager } from '../../shared/application/ports';
import type { Currency } from '../../shared/domain/Currency';
import { Money } from '../../shared/domain/Money';
import { PAYMENT_REFUNDED, type PaymentRefunded } from '../contracts/events';
import { RefundExceedsPaidError, RefundFailedError } from '../domain/errors';
import type { Payment } from '../domain/Payment';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { CardPaymentGateway, PayPalGateway, RefundResult } from './ports';

export interface OrderRefundRequest {
  readonly orderId: string;
  /**
   * Операция, ради которой возвращаются деньги: returnId возврата позиций или отмена заказа.
   * Повтор той же операции не возвращает деньги второй раз.
   */
  readonly operationId: string;
  /** Сколько вернуть всего по заказу в рамках операции. */
  readonly amountMinor: number;
  readonly currency: Currency;
  readonly reason: string;
  /**
   * true — отмена заказа: сумма обязана совпасть со всем, что ещё осталось на платежах заказа
   * (иначе контексты рассогласованы); false — возврат части позиций: сумма не больше остатка.
   */
  readonly refundEverything: boolean;
}

/** Ключ операции возврата при отмене заказа. */
export function cancellationOperationId(orderId: string): string {
  return `cancel:${orderId}`;
}

/**
 * Возврат денег по заказу: при возврате части позиций и при отмене. Заказ мог быть оплачен
 * несколькими платежами (частями, разными способами), поэтому сумма **распределяется по платежам**:
 * по успешным платежам в порядке их создания, с каждого — не больше его невозвращённого остатка,
 * пока сумма не набрана. Так возвратов у провайдеров меньше всего, а сумма возвратов по платежу никогда
 * не превышает сам платёж. Каждый возврат идёт через того же провайдера, который принял платёж
 * (карточный шлюз или PayPal), в валюте заказа; причина передаётся провайдеру, сохраняется в платеже
 * и публикуется в PaymentRefunded (по событию на каждый затронутый платёж).
 *
 * Вызывается в транзакции операции заказа (по событиям OrderItemsReturned и OrderCancelled). Если
 * остатка на платежах не хватает или провайдер отказал, бросается ошибка и операция заказа откатывается
 * целиком. Возвраты, которые провайдеры к этому моменту уже выполнили, при повторе не задвоятся: ключ
 * идемпотентности привязан к операции и платежу. Повтор уже выполненной операции ничего не делает.
 */
export class RefundOrderPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly cardGateway: CardPaymentGateway,
    private readonly payPalGateway: PayPalGateway,
    private readonly events: EventPublisher,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(request: OrderRefundRequest): Promise<void> {
    if (request.amountMinor === 0) return;
    await this.tx.runInTransaction(async () => {
      const found = await this.payments.findByOrderId(request.orderId);
      // findByOrderId отдаёт платежи в порядке создания; сортировка устойчива и лишь страхует этот порядок.
      const received = found
        .filter((p) => p.isSucceeded() || p.status === 'refunded')
        .sort((a, b) => a.toSnapshot().createdAt.getTime() - b.toSnapshot().createdAt.getTime());
      if (received.some((p) => p.currency !== request.currency)) {
        throw new Error(`Refund currency ${request.currency} does not match payments of order ${request.orderId}`);
      }

      // Сначала блокируем все платежи заказа, затем считаем: параллельный возврат не проскочит между ними.
      const locked: Payment[] = [];
      for (const p of received) locked.push((await this.payments.lockById(p.id))!);

      const alreadyDone = locked.reduce((sum, p) => sum + p.refundedFor(request.operationId), 0);
      let remaining = request.amountMinor - alreadyDone;
      if (remaining < 0) {
        throw new Error(`Operation ${request.operationId} refunded more than requested for order ${request.orderId}`);
      }
      if (remaining === 0) return; // повтор уже выполненной операции

      const refundable = locked.reduce((sum, p) => sum + p.refundableAmount.amountMinor, 0);
      if (remaining > refundable) {
        throw new RefundExceedsPaidError(request.orderId, remaining, refundable, request.currency);
      }
      if (request.refundEverything && remaining !== refundable) {
        throw new Error(
          `Refund of ${remaining} ${request.currency} for cancelled order ${request.orderId} does not match what is left on its payments (${refundable})`,
        );
      }

      for (const payment of locked) {
        if (remaining === 0) break;
        if (payment.refundedFor(request.operationId) > 0) continue;
        const part = Math.min(remaining, payment.refundableAmount.amountMinor);
        if (part === 0) continue;
        await this.refund(payment, Money.of(part, payment.currency), request);
        remaining -= part;
      }
    });
  }

  private async refund(payment: Payment, amount: Money, request: OrderRefundRequest): Promise<void> {
    const result = await this.refundWithProvider(payment, amount, request);
    if (result.status === 'failed') {
      throw new RefundFailedError(request.orderId, `payment ${payment.id}: ${result.reason}`);
    }

    const now = this.clock.now();
    payment.recordRefund(
      { operationId: request.operationId, refundId: result.refundId, amount, reason: request.reason },
      now,
    );
    await this.payments.update(payment);

    const event: PaymentRefunded = {
      type: PAYMENT_REFUNDED,
      occurredAt: now,
      paymentId: payment.id,
      orderId: payment.orderId,
      customerId: payment.customerId,
      operationId: request.operationId,
      amountMinor: amount.amountMinor,
      refundedMinor: payment.refundedAmount.amountMinor,
      currency: payment.currency,
      method: payment.method,
      refundId: result.refundId,
      reason: request.reason,
    };
    await this.events.publish(event);
  }

  /** Выбор провайдера по способу, которым был принят платёж; валюта — как у платежа. */
  private refundWithProvider(payment: Payment, amount: Money, request: OrderRefundRequest): Promise<RefundResult> {
    const transactionId = payment.providerTransactionId;
    if (!transactionId) throw new Error(`Payment ${payment.id} has no provider transaction`);
    const idempotencyKey = `refund-${request.operationId}-${payment.id}`;

    switch (payment.instrument.method) {
      case 'card':
        return this.cardGateway.refund({
          idempotencyKey,
          transactionId,
          amountMinor: amount.amountMinor,
          currency: payment.currency,
          reason: request.reason,
        });
      case 'paypal':
        return this.payPalGateway.refund({
          idempotencyKey,
          captureId: transactionId,
          amountMinor: amount.amountMinor,
          currency: payment.currency,
          reason: request.reason,
        });
    }
  }
}
