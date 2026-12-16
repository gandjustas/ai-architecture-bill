import type { CardDetails } from '../domain/CardDetails';

/** Порт внешнего платёжного шлюза (эквайринга). */
export interface ChargeRequest {
  /** Ключ идемпотентности: повтор запроса с тем же ключом не списывает деньги дважды. */
  readonly idempotencyKey: string;
  readonly amountKopecks: number;
  readonly currency: 'RUB';
  readonly card: CardDetails;
  readonly description: string;
}

export type ChargeResult =
  | { readonly status: 'succeeded'; readonly transactionId: string }
  | { readonly status: 'declined'; readonly reason: string };

export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** Порт: что контексту payments нужно знать о заказе. Реализуется адаптером к API контекста orders. */
export interface PayableOrder {
  readonly orderId: string;
  readonly customerId: string;
  readonly amountKopecks: number;
  readonly status: 'pending_payment' | 'paid' | 'cancelled';
}

export interface OrderGateway {
  /** Блокирует заказ до конца текущей транзакции. */
  lockForPayment(orderId: string): Promise<PayableOrder | null>;
}
