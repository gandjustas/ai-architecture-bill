export type Role = 'customer' | 'manager' | 'support' | 'admin';

export type Currency = 'RUB' | 'USD' | 'EUR';

export const CURRENCIES: readonly Currency[] = ['RUB', 'USD', 'EUR'];

export interface AuthUser {
  id: number;
  email: string;
  role: Role;
  /** Lowercased region code used for regional access rules. */
  region: string;
}

/** Delivery address entered by the buyer at checkout. */
export interface DeliveryAddress {
  region: string;
  city: string;
  street: string;
  postalCode?: string;
}

export type OrderStatus = 'pending_payment' | 'paid' | 'delivered' | 'cancelled';
