import type { Actor } from '../../shared/domain/Actor';
import type { Card } from '../domain/Card';
import type { PayableOrder } from '../domain/Payment';

export interface ChargeRequest {
  readonly amountKopecks: number;
  readonly currency: 'RUB';
  readonly card: Card;
  readonly description: string;
  /** Повтор запроса с тем же ключом не должен приводить к двойному списанию. */
  readonly idempotencyKey: string;
}

export type ChargeResult = { approved: true; transactionId: string } | { approved: false; reason: string };

/** Порт платёжного шлюза (эквайринга). */
export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** Исходящий порт контекста payments к контексту orders. */
export interface OrdersPort {
  /**
   * Блокирует заказ до конца текущей транзакции. null — заказа нет
   * или он не принадлежит плательщику.
   */
  lockOrderForPayment(orderId: string, payer: Actor): Promise<PayableOrder | null>;
  markOrderPaid(orderId: string, paymentId: string): Promise<void>;
}
