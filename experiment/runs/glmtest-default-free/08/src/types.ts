export type Role = 'customer' | 'manager' | 'support' | 'admin';

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
