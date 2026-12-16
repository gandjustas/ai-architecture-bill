import type { Currency } from '../../shared/domain/money';
import type { Payment, PaymentMethod, PaymentStatus } from '../domain/Payment';

export interface PaymentDto {
  id: string;
  orderId: string;
  /** Регион заказа (регион доставки); по нему поддержка и администратор видят платёж. */
  orderRegion: string | null;
  method: PaymentMethod;
  amountKopecks: number;
  currency: Currency;
  status: PaymentStatus;
  cardLast4: string | null;
  cardBrand: string | null;
  providerReference: string | null;
  /** Для PayPal в статусе pending — куда перенаправить покупателя. */
  approvalUrl: string | null;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  /** Сколько возвращено (частичные возвраты оставляют платёж succeeded). */
  refundedKopecks: number;
  refundedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function toPaymentDto(p: Payment): PaymentDto {
  return {
    id: p.id,
    orderId: p.orderId,
    orderRegion: p.orderRegion,
    method: p.method,
    amountKopecks: p.amountKopecks,
    currency: p.currency,
    status: p.status,
    cardLast4: p.cardLast4,
    cardBrand: p.cardBrand,
    providerReference: p.providerReference,
    approvalUrl: p.isPending ? p.approvalUrl : null,
    gatewayTransactionId: p.gatewayTransactionId,
    failureReason: p.failureReason,
    refundedKopecks: p.refundedKopecks,
    refundedAt: p.refundedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}
