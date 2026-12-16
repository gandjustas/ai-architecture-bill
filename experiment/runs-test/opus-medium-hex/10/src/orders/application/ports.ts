import { Actor } from '../../shared/domain/actor';

/**
 * What the orders context needs from the product catalog. Implemented in
 * infrastructure by an adapter over the catalog's published API.
 */
export interface CatalogProduct {
  productId: string;
  name: string;
  priceKopecks: number;
  currency: string;
  stock: number;
}

export interface ReservedItem {
  productId: string;
  name: string;
  unitPriceKopecks: number;
  currency: string;
  quantity: number;
}

export interface ProductCatalogPort {
  findProducts(productIds: string[]): Promise<CatalogProduct[]>;
  reserve(items: { productId: string; quantity: number }[]): Promise<ReservedItem[]>;
  release(items: { productId: string; quantity: number }[]): Promise<void>;
}

export interface RefundedPayment {
  refundId: string;
  paymentId: string;
  method: string;
  amountKopecks: number;
}

/** Result of refunding every successful payment of an order. */
export interface OrderRefund {
  refunds: RefundedPayment[];
  totalKopecks: number;
  currency: string;
  reason: string;
}

/** What the orders context needs from payments to return money. */
export interface PaymentRefundPort {
  /** Refunds what is left of all successful payments of the order via their providers; throws if any refund fails. */
  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<OrderRefund>;
  /** Refunds the given amount, spread over the order's successful payments; throws if any refund fails. */
  refundAmount(orderId: string, amountKopecks: number, reason: string, requestedBy: Actor): Promise<OrderRefund>;
}
