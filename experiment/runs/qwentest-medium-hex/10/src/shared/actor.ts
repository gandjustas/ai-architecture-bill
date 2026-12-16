export type Role = 'customer' | 'manager' | 'support' | 'admin';

export interface Actor {
  userId: string;
  role: Role;
  region: string | null;
}

export function isRole(value: unknown): value is Role {
  return value === 'customer' || value === 'manager' || value === 'support' || value === 'admin';
}
