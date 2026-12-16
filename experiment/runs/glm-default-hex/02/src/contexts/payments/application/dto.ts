import { Kopecks } from '../../../shared/domain/money';
import { Payment, PaymentMethod, PaymentStatus } from '../../domain/payment';

export interface PaymentDto {
  id: string;
  orderId: string;
  method: PaymentMethod;
  amountKopecks: Kopecks;
  status: PaymentStatus;
  cardLast4: string | null;
  gatewayTransactionId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export function toPaymentDto(payment: Payment): PaymentDto {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    amountKopecks: payment.amountKopecks,
    status: payment.status,
    cardLast4: payment.cardLast4,
    gatewayTransactionId: payment.gatewayTransactionId,
    failureReason: payment.failureReason,
    createdAt: payment.createdAt.toISOString(),
  };
}
