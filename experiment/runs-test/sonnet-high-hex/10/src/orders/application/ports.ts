import { Currency } from '../../shared/kernel/money';
import { Cart } from '../domain/cart';
import { Order } from '../domain/order';

/** Outbound port: persistence of carts. */
export interface CartRepository {
  /** Read-only snapshot (empty cart if the user has none). */
  findByUserId(userId: string): Promise<Cart>;
  /**
   * Loads the cart and serializes concurrent modifications by the same user
   * until the surrounding transaction ends.
   */
  loadForUpdate(userId: string): Promise<Cart>;
  save(cart: Cart): Promise<void>;
}

/** Outbound port: persistence of orders. */
export interface OrderRepository {
  add(order: Order): Promise<void>;
  /** Persists status changes of an existing order. */
  save(order: Order): Promise<void>;
  findById(id: string): Promise<Order | null>;
  /** Loads the order and locks it until the surrounding transaction ends. */
  findByIdForUpdate(id: string): Promise<Order | null>;
  findByUserId(userId: string): Promise<Order[]>;
  /** Orders whose delivery address is in the region (normalized), newest first. */
  findByRegion(region: string): Promise<Order[]>;
}

export interface CatalogProduct {
  readonly id: string;
  readonly name: string;
  /** Price in minor units of `currency`. */
  readonly priceKopecks: number;
  readonly currency: Currency;
  readonly stock: number;
}

export interface StockLine {
  readonly productId: string;
  readonly quantity: number;
}

/** Outbound port to the catalog context (implemented by an anti-corruption adapter). */
export interface CatalogGateway {
  findProducts(ids: string[]): Promise<CatalogProduct[]>;
  /** All-or-nothing; throws `insufficient_stock` / `product_not_found`. */
  reserveStock(lines: StockLine[]): Promise<void>;
  releaseStock(lines: StockLine[]): Promise<void>;
}

export interface CardData {
  readonly number: unknown;
  readonly expMonth: unknown;
  readonly expYear: unknown;
  readonly cvc: unknown;
}

/** The payment method chosen by the customer. */
export type PaymentMethod =
  | { readonly type: 'card'; readonly card: CardData }
  | { readonly type: 'paypal'; readonly email: unknown };

export interface PaymentOutcome {
  readonly approved: boolean;
  readonly paymentId: string;
  readonly method: 'card' | 'paypal';
  readonly declineReason?: string;
}

/** One payment of the order that was returned. */
export interface RefundedPayment {
  readonly refundId: string;
  /** The provider this payment was made with (and the money goes back to). */
  readonly method: 'card' | 'paypal';
  readonly amountKopecks: number;
  /** The currency the payment was made in; the refund is made in it too. */
  readonly currency: Currency;
}

export interface RefundOutcome {
  /** True when at least the requested total has been returned. */
  readonly succeeded: boolean;
  /** All successful refunds of the order so far (also earlier ones). */
  readonly refunds: RefundedPayment[];
  /** Sum of those refunds. */
  readonly refundedKopecks: number;
  readonly failureReason?: string;
}

/** Outbound port to the payments context (implemented by an anti-corruption adapter). */
export interface PaymentGateway {
  charge(request: {
    orderId: string;
    amountKopecks: number;
    currency: Currency;
    method: PaymentMethod;
    /** The order's delivery region, recorded with the payment so that support of that region can see it. */
    region: string | null;
  }): Promise<PaymentOutcome>;
  /**
   * Returns money of the order's payments (each through the provider that took it, oldest first)
   * until `totalKopecks` has been returned in total, or everything paid when it is omitted.
   * Asking again for the same total returns nothing twice.
   */
  refund(request: { orderId: string; reason: string; totalKopecks?: number }): Promise<RefundOutcome>;
}
