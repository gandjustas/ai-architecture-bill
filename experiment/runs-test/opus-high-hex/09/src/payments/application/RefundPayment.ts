import type { Clock, IdGenerator, TransactionManager } from '../../shared/application/ports';
import type { Actor } from '../../shared/domain/Actor';
import type { Currency } from '../../shared/domain/money';
import type { PaymentMethod } from '../domain/Payment';
import { Refund } from '../domain/Refund';
import { PaymentNotFoundError, RefundFailedError, RefundForbiddenError } from '../domain/errors';
import type { PaymentRepository } from '../domain/PaymentRepository';
import type { RefundRepository } from '../domain/RefundRepository';
import type { RefundGateway } from './ports';

export interface RefundPaymentCommand {
  readonly orderId: string;
  readonly paymentId: string;
  readonly amountKopecks: number;
  /** Валюта заказа: возврат проходит только в валюте платежа. */
  readonly currency: Currency;
  /** Причина возврата (для отмены заказа — причина отмены); уходит провайдеру и хранится в возврате. */
  readonly reason: string;
  /** Кто запросил возврат: плательщик или администратор (поддержке возвраты запрещены). */
  readonly requestedBy: Actor;
}

export interface RefundDto {
  id: string;
  paymentId: string;
  orderId: string;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  providerRefundId: string;
  reason: string;
  createdAt: string;
}

/** Явно объявленный интерфейс контекста payments для других контекстов. */
export interface PaymentsApi {
  /** Возвращает деньги по платежу заказа через того же провайдера, которым платили. */
  refundPayment(cmd: RefundPaymentCommand): Promise<RefundDto>;
}

/** Провайдер возврата для каждого способа оплаты — добавление способа не скомпилируется без него. */
export type RefundGateways = Readonly<Record<PaymentMethod, RefundGateway>>;

export class RefundPayment implements PaymentsApi {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly gateways: RefundGateways,
    private readonly tx: TransactionManager,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  refundPayment(cmd: RefundPaymentCommand): Promise<RefundDto> {
    return this.tx.run(async () => {
      const payment = await this.payments.findByIdForUpdate(cmd.paymentId);
      if (!payment || payment.orderId !== cmd.orderId) throw new PaymentNotFoundError(cmd.paymentId);
      if (!payment.canBeRefundedBy(cmd.requestedBy)) throw new RefundForbiddenError(payment.id);
      payment.assertRefundable(cmd.amountKopecks, cmd.currency);

      const refundId = this.ids.next();
      const result = await this.gateways[payment.method].refund({
        transactionId: payment.gatewayTransactionId!,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
        reason: cmd.reason,
        // Один возврат на платёж: ключ зависит только от платежа. Если отмена заказа откатилась после того, как
        // провайдер уже вернул часть платежей, повторная отмена получит те же возвраты, а не вернёт деньги дважды.
        idempotencyKey: `refund:${payment.id}`,
      });
      if (!result.approved) throw new RefundFailedError(payment.id, result.reason);

      const now = this.clock.now();
      const refund = Refund.forPayment({ id: refundId, payment, providerRefundId: result.refundId, reason: cmd.reason, now });
      payment.markRefunded(now);
      await this.refunds.add(refund);
      await this.payments.save(payment);
      return {
        id: refund.id,
        paymentId: refund.paymentId,
        orderId: refund.orderId,
        method: refund.method,
        amountKopecks: refund.amountKopecks,
        currency: refund.currency,
        providerRefundId: refund.providerRefundId,
        reason: refund.reason,
        createdAt: refund.createdAt.toISOString(),
      };
    });
  }
}
