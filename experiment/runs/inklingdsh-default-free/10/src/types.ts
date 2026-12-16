export type UserRole = 'customer' | 'manager' | 'support' | 'admin';

/** Roles that may cancel orders (and issue refunds). */
export const CANCEL_ROLES: readonly UserRole[] = ['customer', 'manager', 'admin'];

/** Supported currencies. Amounts are always stored as integer minor units
 *  (kopecks in RUB, cents in USD/EUR). */
export const CURRENCIES = ['RUB', 'USD', 'EUR'] as const;
export type Currency = (typeof CURRENCIES)[number];

export interface User {
  id: number;
  email: string;
  role: UserRole;
  /** region this user is scoped to — ops roles (manager/admin/support) see and
   *  act only on orders in this region; null while not yet set */
  region: string | null;
  created_at: Date;
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  /** price in minor units, e.g. kopecks for RUB, cents for USD/EUR */
  price_kopecks: number;
  /** currency of the price — RUB | USD | EUR */
  currency: Currency;
  stock: number;
  created_at: Date;
  updated_at: Date;
}

export interface CartItem {
  id: number;
  user_id: number;
  product_id: number;
  quantity: number;
  created_at: Date;
  updated_at: Date;
}

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export type PaymentMethod = 'card' | 'paypal';

export interface Order {
  id: number;
  user_id: number;
  status: OrderStatus;
  /** final amount after the discount, in minor units */
  total_kopecks: number;
  /** discount subtracted from the order, in minor units */
  discount_kopecks: number;
  /** promo code that was applied, if any */
  promo_code: string | null;
  /** currency of the order — every item is in this currency */
  currency: Currency;
  /** full human-readable delivery address given at checkout */
  delivery_address: string;
  /** normalized delivery region derived from the delivery address */
  delivery_region: string;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  /** set when the warehouse starts assembling the order — afterwards the
   *  order cannot be cancelled */
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  /** reason recorded when the order was cancelled */
  cancel_reason: string | null;
  refunded_at: Date | null;
  refund_transaction_id: string | null;
  payment_method: PaymentMethod | null;
  payment_transaction_id: string | null;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  price_kopecks: number;
  quantity: number;
  line_total_kopecks: number;
}

/** One successful payment for an order. */
export interface OrderPayment {
  id: number;
  order_id: number;
  /** amount paid, in minor units — the order may be paid in several parts */
  amount_kopecks: number;
  /** currency of the payment — always the order's currency */
  currency: Currency;
  method: PaymentMethod;
  /** opaque id from the (stub) gateway */
  transaction_id: string;
  created_at: Date;
}

/** One line of a refund: the returned position. */
export interface OrderRefundItem {
  product_id: number;
  quantity: number;
  /** price × quantity for the returned part, in minor units */
  line_total_kopecks: number;
}

/** One payment-allocation inside a refund (the refund is split across payments). */
export interface OrderRefundAllocation {
  payment_id: number;
  method: PaymentMethod;
  /** the payment's original transaction being refunded */
  original_transaction_id: string;
  /** the refund transaction id (from the stub gateway) */
  transaction_id: string;
  amount_kopecks: number;
}

/** One partial refund of an order — issued explicitly, without cancelling it. */
export interface OrderRefund {
  id: number;
  order_id: number;
  /** total amount refunded, in minor units (after the order's discount) */
  amount_kopecks: number;
  reason: string;
  items: OrderRefundItem[];
  allocations: OrderRefundAllocation[];
  created_at: Date;
}

/** Authenticated principal attached to the request. */
export interface AuthUser {
  id: number;
  email: string;
  role: UserRole;
  /** region this principal is scoped to (null = not set — sees nothing) */
  region: string | null;
}
