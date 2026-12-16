/**
 * Опубликованные события контекста payments. Другие контексты (orders) подписываются на них
 * и могут импортировать из payments только этот файл.
 */
import { DomainEvent } from '../shared/kernel/ports';

export const PAYMENT_SUCCEEDED = 'payments.payment-succeeded' as const;
export const PAYMENT_FAILED = 'payments.payment-failed' as const;

export interface PaymentSucceeded extends DomainEvent {
  readonly type: typeof PAYMENT_SUCCEEDED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountKopecks: number;
}

export interface PaymentFailed extends DomainEvent {
  readonly type: typeof PAYMENT_FAILED;
  readonly paymentId: string;
  readonly orderId: string;
  readonly reason: string;
}
