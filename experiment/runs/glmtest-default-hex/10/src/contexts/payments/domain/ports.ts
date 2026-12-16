import { Payment } from './payment';
import { Refund, RefundItem } from './refund';
import { Currency } from '../../../shared/money';
import { Region } from '../../../shared/regions';

/** Status of an order as seen by the payments context. */
export type PayableOrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface PayableOrder {
  orderId: string;
  userId: string;
  status: PayableOrderStatus;
  totalMinorUnits: number;
  currency: Currency;
  deliveryRegion: Region;
}

export interface RefundableOrderItem {
  productId: string;
  title: string;
  unitPriceMinorUnits: number;
  quantity: number;
}

/** Order details needed to compute a partial item refund. */
export interface RefundableOrder {
  orderId: string;
  userId: string;
  status: PayableOrderStatus;
  currency: Currency;
  deliveryRegion: Region;
  subtotalMinorUnits: number;
  discountMinorUnits: number;
  items: RefundableOrderItem[];
}

/**
 * Each external payment system gets its own port with its own API shape:
 * the card gateway speaks "card number in / transaction id out", PayPal speaks
 * "account email in / capture id out". They intentionally share nothing.
 * Both also know how to return money for a charge they made, in the currency
 * of the original charge.
 */
export interface CardChargeRequest {
  orderId: string;
  amountMinorUnits: number;
  currency: Currency;
  cardNumber: string;
}

export type CardChargeResult =
  | { status: 'succeeded'; transactionId: string }
  | { status: 'failed'; reason: string };

export interface CardRefundRequest {
  orderId: string;
  transactionId: string;
  amountMinorUnits: number;
  currency: Currency;
}

export type CardRefundResult =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

export interface CardPaymentGateway {
  charge(request: CardChargeRequest): Promise<CardChargeResult>;
  refund(request: CardRefundRequest): Promise<CardRefundResult>;
}

export interface PaypalPaymentRequest {
  orderId: string;
  amountMinorUnits: number;
  currency: Currency;
  accountEmail: string;
}

export type PaypalPaymentResult =
  | { status: 'succeeded'; captureId: string }
  | { status: 'failed'; reason: string };

export interface PaypalRefundRequest {
  orderId: string;
  captureId: string;
  amountMinorUnits: number;
  currency: Currency;
}

export type PaypalRefundResult =
  | { status: 'succeeded'; refundId: string }
  | { status: 'failed'; reason: string };

export interface PaypalGateway {
  pay(request: PaypalPaymentRequest): Promise<PaypalPaymentResult>;
  refund(request: PaypalRefundRequest): Promise<PaypalRefundResult>;
}

/** Port: persistence of payments. An order may have many payment attempts. */
export interface PaymentRepository {
  save(payment: Payment): Promise<void>;
  /** All payment attempts for the order, oldest first. */
  listByOrderId(orderId: string): Promise<Payment[]>;
  /** Successful payments for the order, oldest first. */
  listSucceededByOrderId(orderId: string): Promise<Payment[]>;
}

/** Port: persistence of refunds. An order may have several refunded payments. */
export interface RefundRepository {
  save(refund: Refund): Promise<void>;
  /** All refund attempts for the order, oldest first. */
  listByOrderId(orderId: string): Promise<Refund[]>;
}

/**
 * Port: the only way the payments context talks to the orders context.
 * Implemented in the composition root by an adapter over order services.
 */
export interface OrderPaymentPort {
  getOrder(orderId: string): Promise<PayableOrder | null>;
  markPaid(orderId: string): Promise<void>;
  /** Order details needed to compute a partial item refund. */
  getRefundableOrder(orderId: string): Promise<RefundableOrder | null>;
  /** Returns refunded goods back to the warehouse. */
  releaseOrderItems(
    orderId: string,
    lines: ReadonlyArray<{ productId: string; quantity: number }>,
  ): Promise<void>;
}
