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

/** What the orders context needs from payments when a paid order is cancelled. */
export interface PaymentRefundPort {
  /** Refunds the order payment via its original provider; throws if the refund fails. */
  refundOrder(orderId: string, reason: string, requestedBy: Actor): Promise<{ refundId: string; method: string; amountKopecks: number; currency: string; reason: string }>;
}
