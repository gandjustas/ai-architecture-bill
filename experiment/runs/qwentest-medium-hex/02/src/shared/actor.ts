export type Role = 'customer' | 'admin';

export interface Actor {
  userId: string;
  role: Role;
}

export function isRole(value: unknown): value is Role {
  return value === 'customer' || value === 'admin';
}
