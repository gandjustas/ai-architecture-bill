import { Currency, PaymentMethod, refundCard } from './payment.service';
import { refundPayment } from './paypal.service';

export interface RefundRecord {
  id: number;
  order_id: number;
  payment_id: number;
  method: PaymentMethod;
  currency: Currency;
  amount_minor: string; // BIGINT pg возвращает строкой
  status: 'succeeded' | 'failed';
  transaction_id: string;
  message: string;
  reason: string; // причина отмены заказа
  created_at: Date;
}

export interface RefundDto {
  id: number;
  orderId: number;
  paymentId: number;
  method: PaymentMethod;
  currency: Currency;
  amountMinor: number;
  status: 'succeeded' | 'failed';
  transactionId: string;
  message: string;
  reason: string;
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
    currency: row.currency,
    amountMinor: Number(row.amount_minor),
    status: row.status,
    transactionId: row.transaction_id,
    message: row.message,
    reason: row.reason,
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
  amountMinor: number,
): RefundResult {
  if (method === 'paypal') {
    return refundPayment(gatewayTransactionId, amountMinor);
  }
  return refundCard(gatewayTransactionId, amountMinor);
}
