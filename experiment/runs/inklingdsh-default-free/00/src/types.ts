export type UserRole = 'customer' | 'admin';

export interface User {
  id: number;
  email: string;
  role: UserRole;
  created_at: Date;
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  /** price in kopecks (1 rub = 100 kopecks) */
  price_kopecks: number;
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

export type OrderStatus = 'pending' | 'paid' | 'cancelled';

export interface Order {
  id: number;
  user_id: number;
  status: OrderStatus;
  total_kopecks: number;
  created_at: Date;
  updated_at: Date;
  paid_at: Date | null;
  cancelled_at: Date | null;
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

/** Authenticated principal attached to the request. */
export interface AuthUser {
  id: number;
  email: string;
  role: UserRole;
}
