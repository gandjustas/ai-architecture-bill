export type Role = 'customer' | 'admin' | 'manager' | 'support';

export type Currency = 'RUB' | 'USD' | 'EUR';

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  role: Role;
  region: string | null;
  created_at: Date;
}

export interface ProductRow {
  id: number;
  name: string;
  description: string;
  price_kopecks: number;
  currency: Currency;
  stock: number;
  created_at: Date;
}

export interface OrderRow {
  id: number;
  user_id: number;
  status: OrderStatus;
  subtotal_kopecks: number;
  discount_kopecks: number;
  total_kopecks: number;
  promo_code: string | null;
  currency: Currency;
  region: string | null;
  delivery_address: Record<string, unknown> | null;
  created_at: Date;
  paid_at: Date | null;
  assembly_started_at: Date | null;
  delivered_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

export interface RefundRow {
  id: number;
  order_id: number;
  payment_id: number;
  refund_request_id: number | null;
  amount_kopecks: number;
  currency: Currency;
  status: 'succeeded' | 'failed';
  provider_refund_id: string;
  reason: string | null;
  created_at: Date;
}

export interface RefundRequestRow {
  id: number;
  order_id: number;
  reason: string;
  amount_kopecks: number;
  currency: Currency;
  created_by: number;
  created_at: Date;
}

export interface OrderItemRow {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  price_kopecks: number;
  quantity: number;
  returned_quantity: number;
}

export interface AuthUser {
  id: number;
  role: Role;
  region: string | null;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}
