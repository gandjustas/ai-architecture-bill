import { PaymentMethod, refundCard } from './payment.service';
import { refundPayment } from './paypal.service';

export interface RefundRecord {
  id: number;
  order_id: number;
  payment_id: number;
  method: PaymentMethod;
  amount_kopecks: string; // BIGINT pg возвращает строкой
  status: 'succeeded' | 'failed';
  transaction_id: string;
  message: string;
  created_at: Date;
}

export interface RefundDto {
  id: number;
  orderId: number;
  paymentId: number;
  method: PaymentMethod;
  amountKopecks: number;
  status: 'succeeded' | 'failed';
  transactionId: string;
  message: string;
  createdAt: Date;
}

export interface RefundResult {
  status: 'succeeded' | 'failed';
  transactionId: string;
  message: string;
}

export function toRefundDto(row: RefundRecord): RefundDto {
  return {
    id: row.id,
    orderId: row.order_id,
    paymentId: row.payment_id,
    method: row.method,
    amountKopecks: Number(row.amount_kopecks),
    status: row.status,
    transactionId: row.transaction_id,
    message: row.message,
    createdAt: row.created_at,
  };
}

/**
 * Единая точка возврата средств: маршрутизирует рефанд тому провайдеру,
 * которым был оплачен заказ (card → карточный шлюз, paypal → PayPal API).
 */
export function refundByMethod(
  method: PaymentMethod,
  gatewayTransactionId: string,
  amountKopecks: number,
): RefundResult {
  if (method === 'paypal') {
    return refundPayment(gatewayTransactionId, amountKopecks);
  }
  return refundCard(gatewayTransactionId, amountKopecks);
}
