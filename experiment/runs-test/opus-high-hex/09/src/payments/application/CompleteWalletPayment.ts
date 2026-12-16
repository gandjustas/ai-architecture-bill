import type { Clock, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import { assertOrderPayable, assertWithinBalance, type Payment } from '../domain/Payment';
import {
  OrderNotPayableError,
  PaymentDeclinedError,
  PaymentExceedsBalanceError,
  PaymentNotApprovedError,
  PaymentNotFoundError,
  PaymentNotPendingError,
  PaymentOrderNotFoundError,
} from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import { toPaymentDto, type PaymentDto } from './dto';
import type { OrdersPort, WalletGateway } from './ports';

type Outcome = { kind: 'paid'; payment: Payment } | { kind: 'failed'; error: Error };

/**
 * Завершение PayPal-платежа после того, как покупатель подтвердил его у провайдера:
 * списываем деньги (capture) и переводим заказ в «оплачен».
 */
export class CompleteWalletPayment {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly orders: OrdersPort,
    private readonly paypal: WalletGateway,
    private readonly tx: TransactionManager,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor, paymentId: string): Promise<PaymentDto> {
    const outcome = await this.tx.run<Outcome>(async () => {
      const found = await this.payments.findById(paymentId);
      if (!found || found.payerId !== actor.userId || found.method !== 'paypal') {
        throw new PaymentNotFoundError(paymentId);
      }
      // Порядок блокировок как у оплаты картой и отмены: сначала заказ, затем платёж.
      const order = await this.orders.lockOrderForPayment(found.orderId, actor);
      if (!order) throw new PaymentOrderNotFoundError(found.orderId);
      const payment = await this.payments.findByIdForUpdate(paymentId);
      if (!payment) throw new PaymentNotFoundError(paymentId);
      if (!payment.isPending) throw new PaymentNotPendingError(payment.id, payment.status);

      try {
        assertOrderPayable(order);
        // Пока покупатель подтверждал PayPal, заказ могли доплатить другими платежами — переплата запрещена.
        assertWithinBalance(order, payment.amountKopecks);
      } catch (error) {
        // Заказ отменили, оплатили или остаток стал меньше платежа — деньги не списываем.
        payment.decline(
          error instanceof PaymentExceedsBalanceError ? 'exceeds_order_balance' : 'order_not_payable',
          this.clock.now(),
        );
        await this.payments.save(payment);
        return { kind: 'failed', error: error as OrderNotPayableError | PaymentExceedsBalanceError };
      }

      const result = await this.paypal.capture(payment.providerReference ?? '', payment.id);
      switch (result.status) {
        case 'not_approved':
          throw new PaymentNotApprovedError(payment.id, payment.approvalUrl);
        case 'declined':
          payment.decline(result.reason, this.clock.now());
          await this.payments.save(payment);
          return { kind: 'failed', error: new PaymentDeclinedError(payment.id, result.reason) };
        case 'completed':
          if (result.amountKopecks !== payment.amountKopecks || result.currency !== payment.currency) {
            throw new Error(
              `Captured ${result.amountKopecks} ${result.currency} differs from expected ${payment.amountKopecks} ${payment.currency}`,
            );
          }
          payment.complete(result.transactionId, this.clock.now());
          await this.payments.save(payment);
          await this.orders.recordPayment(order.orderId, payment.id, payment.amountKopecks);
          return { kind: 'paid', payment };
      }
    });

    // Отказ сохранён (транзакция закоммичена), теперь сообщаем о нём вызывающему.
    if (outcome.kind === 'failed') throw outcome.error;
    return toPaymentDto(outcome.payment);
  }
}
