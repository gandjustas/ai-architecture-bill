export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
