import { Money } from '../../shared/domain/money';
import { CardDetails } from '../domain/card';
import { Payment } from '../domain/payment';

export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  listByOrder(orderId: string): Promise<Payment[]>;
}

export interface ChargeRequest {
  amount: Money;
  card: CardDetails;
  /** Ключ идемпотентности для провайдера. */
  idempotencyKey: string;
  description: string;
}

export type ChargeResult =
  | { approved: true; transactionId: string }
  | { approved: false; reason: string };

/** Исходящий порт к платёжному шлюзу. */
export interface PaymentGateway {
  charge(request: ChargeRequest): Promise<ChargeResult>;
}

/** Что payments нужно знать о заказе. */
export interface OrderToPay {
  orderId: string;
  customerId: string;
  amount: Money;
  awaitingPayment: boolean;
}

/** Исходящий порт к контексту orders (anti-corruption layer). */
export interface OrdersGateway {
  /** Блокирует заказ до конца текущей транзакции. */
  findOrderToPay(orderId: string): Promise<OrderToPay | null>;
}
